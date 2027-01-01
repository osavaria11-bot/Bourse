#!/usr/bin/env python3
"""One-session historical VaR at current target weights, separate from ledgers."""
import argparse
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import hashlib
import json
import math
from pathlib import Path
import sys
from zoneinfo import ZoneInfo
from urllib.parse import quote, urlencode

if str(Path(__file__).parent) not in sys.path:sys.path.insert(0,str(Path(__file__).parent))
import daily_fnb as F
from fnb_sources import Client, FID

ROOT=Path(__file__).resolve().parents[1]
CONFIDENCE=.95
MIN_OBSERVATIONS=252
MARKET_RETURN_BASIS='adjusted_market_close_total_return'

def window_start(analysis):
    tickers={t for key in analysis['order'] for t in analysis['results'][key]['weights']}
    return max([analysis['dates'][0]+'-01']+[analysis.get('source_dates',{}).get(t,{}).get('first_full_month',analysis['dates'][0])+'-01' for t in tickers])

def signature(analysis):
    value={'start':window_start(analysis),'weights':{key:analysis['results'][key]['weights'] for key in analysis['order']}}
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def historical_var(returns, confidence=CONFIDENCE):
    if not returns or any(not math.isfinite(v) for v in returns):raise ValueError('Incomplete daily returns')
    return sorted(-r for r in returns)[math.ceil(len(returns)*confidence)-1]

def distribution_shape(returns):
    n=len(returns)
    if n<4 or any(not math.isfinite(v) for v in returns):return {'skewness':None,'excess_kurtosis':None}
    mean=sum(returns)/n;centered=[v-mean for v in returns];m2=sum(v*v for v in centered)/n
    if m2<=1e-24:return {'skewness':None,'excess_kurtosis':None}
    m3=sum(v**3 for v in centered)/n;m4=sum(v**4 for v in centered)/n
    skew=math.sqrt(n*(n-1))/(n-2)*m3/m2**1.5
    excess=(n-1)/((n-2)*(n-3))*((n+1)*(m4/m2**2-3)+6)
    return {'skewness':skew,'excess_kurtosis':excess}

def build(analysis, prices, cutoff, generated_at, return_series=None):
    start=date.fromisoformat(window_start(analysis));anchor=F.previous_trading_day(start-timedelta(days=1))
    sessions=[];day=anchor
    while day.isoformat()<=cutoff:
        if F.trading_day(day):sessions.append(day.isoformat())
        day+=timedelta(days=1)
    tickers=sorted({ticker for key in analysis['order'] for ticker in analysis['results'][key]['weights']})
    daily={t:[] for t in tickers};accepted=[];missing=[];return_series=return_series or {}
    for before,after in zip(sessions,sessions[1:]):
        if after<start.isoformat():continue
        if any(after not in return_series[t] if t in return_series else before not in prices.get(t,{}) or after not in prices.get(t,{}) for t in tickers):missing.append(after);continue
        values={t:return_series[t][after] if t in return_series else prices[t][after]['adjusted_close']/prices[t][before]['adjusted_close']-1 for t in tickers}
        if any(not math.isfinite(v) or abs(v)>.5 for v in values.values()):raise ValueError('Suspicious adjusted daily move; verify source/splits before publishing: '+after)
        for t,v in values.items():daily[t].append(v)
        accepted.append(after)
    expected=len(sessions)-1
    if len(accepted)<MIN_OBSERVATIONS or len(accepted)<expected*.98:raise ValueError(f'Insufficient common daily coverage: {len(accepted)}/{expected}')
    if not accepted or accepted[-1]!=cutoff:raise ValueError('Latest completed session missing from daily VaR sample')
    results={}
    for key in analysis['order']:
        weights=analysis['results'][key]['weights']
        if any(not math.isfinite(w) or w<0 for w in weights.values()) or abs(sum(weights.values())-1)>1e-8:raise ValueError('Invalid target weights: '+key)
        values=[sum(w*daily[t][i] for t,w in weights.items()) for i in range(len(accepted))]
        results[key]={'weights':weights,'var95':historical_var(values),**distribution_shape(values)}
    return {'schema_version':2,'confidence':CONFIDENCE,'horizon_sessions':1,'method':'historical_current_target_weights_v1',
        'generated_at':generated_at,'as_of':cutoff,'window_start':start.isoformat(),'sample_start':accepted[0],'sample_end':accepted[-1],
        'daily_series':{'currency':'CAD','total_return':True,'dates':accepted,'session_indices':[sessions.index(d) for d in accepted],'returns':daily},
        'observations':len(accepted),'expected_observations':expected,'missing_sessions':missing,
        'weights_signature':signature(analysis),'shape_estimators':'bias_corrected_fisher','status':'current','error':None,'results':results,
        'source':'CAD, rendement total. FEQT : rendements quotidiens officiels Fidelity sur valeur liquidative, utilisés sur toute la fenêtre. Autres FNB : clôtures boursières ajustées Yahoo Finance. Distributions et fractionnements ajustés.',
        'return_basis':{t:('issuer_nav_total_return' if t in return_series else MARKET_RETURN_BASIS) for t in tickers},
        'source_urls':sorted({p['source_url'] for t,rows in prices.items() if t not in return_series for p in rows.values()} | ({'https://www.fidelity.ca/en/products/etfs/feqt/'} if 'FEQT' in return_series else set())),
        'method_note':'Simulation historique à poids cibles actuels constants : somme des poids × rendements réels de chaque séance. Échantillon commun à tous les portefeuilles et benchmarks. FEQT utilise les rendements totaux quotidiens de valeur liquidative de son émetteur sur toute la fenêtre, sans raccorder des prix de fournisseurs différents. Les autres fonds utilisent deux clôtures ajustées consécutives d’une même source. Les séances manquantes sont exclues; aucun rendement sur plusieurs séances ne devient une observation à un jour. Distinct du backtest mensuel rééquilibré en janvier et du suivi réel depuis lancement.'}

def validate(data):
    if data.get('schema_version') not in (1,2) or data.get('horizon_sessions')!=1 or data.get('confidence')!=CONFIDENCE or data.get('method')!='historical_current_target_weights_v1':raise ValueError('Invalid daily VaR schema')
    if data['observations']<MIN_OBSERVATIONS or not data['sample_start']<=data['sample_end']==data['as_of']:raise ValueError('Invalid daily VaR sample')
    if data.get('status') not in ['current','stale']:raise ValueError('Invalid daily VaR source status')
    for key,row in data['results'].items():
        if not math.isfinite(row['var95']) or not -1<=row['var95']<=1 or abs(sum(row['weights'].values())-1)>1e-8:raise ValueError('Invalid daily VaR result: '+key)
        for metric in ['skewness','excess_kurtosis']:
            if metric not in row or row[metric] is not None and not math.isfinite(row[metric]):raise ValueError('Invalid daily distribution shape: '+key)
    if data.get('schema_version')==2:
        series=data['daily_series'];n=data['observations']
        if data.get('expected_observations',0)<n or n<data['expected_observations']*.98 or series['dates'][-1]!=data['as_of']:
            raise ValueError('Invalid daily coverage or latest observation')
        if series.get('currency')!='CAD' or series.get('total_return') is not True or len(series['dates'])!=n or len(set(series['dates']))!=n or sorted(series['dates'])!=series['dates']:raise ValueError('Invalid joint daily dates/currency')
        if len(series['session_indices'])!=n or any(b<=a for a,b in zip(series['session_indices'],series['session_indices'][1:])):raise ValueError('Invalid session indices')
        for ticker,values in series['returns'].items():
            if len(values)!=n or any(not math.isfinite(v) or abs(v)>.5 for v in values):raise ValueError('Invalid joint return series: '+ticker)
        for row in data['results'].values():
            if any(t not in series['returns'] for t in row['weights']):raise ValueError('Missing position returns')
            recomputed=[sum(w*series['returns'][t][i] for t,w in row['weights'].items()) for i in range(n)]
            if abs(historical_var(recomputed)-row['var95'])>1e-10:raise ValueError('Daily VaR inconsistent with retained returns')
    return data

def market_zero_conflicts(data, ledger_dir):
    """Find flat market returns contradicted by two consecutive ledger closes.

    Use the ledger only to check observations; never splice its prices into
    the risk history. Skip NAV returns and any pair with a corporate action
    or change in price source.
    """
    series=data.get('daily_series')
    if not series:
        return
    basis=data.get('return_basis',{})
    market={t:rows for t,rows in series['returns'].items() if basis.get(t)==MARKET_RETURN_BASIS}
    for i,day in enumerate(series['dates']):
        current_file=ledger_dir/(day+'.json')
        if not current_file.is_file():
            continue
        flat=[t for t,rows in market.items() if rows[i]==0.]
        if not flat:
            continue
        previous_day=F.previous_trading_day(date.fromisoformat(day)-timedelta(days=1)).isoformat()
        previous_file=ledger_dir/(previous_day+'.json')
        if not previous_file.is_file():
            continue
        previous,current=F.read(previous_file)['prices'],F.read(current_file)['prices']
        for ticker in flat:
            a,b=previous.get(ticker),current.get(ticker)
            if (not a or not b or b.get('symbol')!=a.get('symbol')
                    or b.get('price_source') not in ('Yahoo Finance','TMX Money')
                    or b.get('price_source')!=a.get('price_source') or b.get('split')!=1.
                    or b.get('distribution')!=0. or b.get('previous_close_revision')
                    or b.get('previous_close_source_change')):
                continue
            if abs(b['close']/a['close']-1.)>.001:
                yield day,ticker


def verify_market_zeros(data, ledger_dir):
    conflict=next(market_zero_conflicts(data,ledger_dir),None)
    if conflict:
        day,ticker=conflict
        raise ValueError(f'Rendement de marché nul contredit par le registre : {ticker} le {day}.')


def quarantine_market_conflicts(data, ledger_dir):
    """Exclude suspect consecutive returns without substituting prices."""
    conflicts={}
    for day,ticker in market_zero_conflicts(data,ledger_dir):
        conflicts.setdefault(day,[]).append(ticker)
    if not conflicts:
        return data
    out=deepcopy(data)
    series=out['daily_series']
    excluded=set(conflicts)
    # Either endpoint of the flat observation may be stale. The following
    # return shares the newer endpoint and cannot be used either.
    excluded.update(F.next_session(date.fromisoformat(day)).isoformat() for day in conflicts)
    excluded={d for d in excluded if d<=data['as_of']}
    kept=[i for i,day in enumerate(series['dates']) if day not in excluded]
    if not kept:
        raise ValueError('Aucun rendement quotidien vérifiable après mise en quarantaine')
    last_old_index=series['session_indices'][-1]
    for field in ('dates','session_indices'):
        series[field]=[series[field][i] for i in kept]
    series['returns']={ticker:[rows[i] for i in kept] for ticker,rows in series['returns'].items()}
    first,last=series['dates'][0],series['dates'][-1]
    missing=sorted({d for d in set(out['missing_sessions'])|excluded if d<=last})
    out.update(as_of=last,sample_start=first,sample_end=last,observations=len(kept),
               expected_observations=out['expected_observations']-last_old_index+series['session_indices'][-1],
               missing_sessions=missing,
               market_source_exclusions={'ledger_conflicts':conflicts,'excluded_sessions':sorted(excluded)})
    if last!=data['as_of']:
        out.update(status='stale',error=f'Clôtures non confirmées dans le risque FNB. Dernier échantillon validé : {last}.')
    for row in out['results'].values():
        values=[sum(w*series['returns'][t][j] for t,w in row['weights'].items()) for j in range(len(kept))]
        row.update(var95=historical_var(values),**distribution_shape(values))
    return validate(out)


def verify_issuer_close_quarantine(evidence, prices, cutoff):
    """Do not restore suspect sessions until the same-listing daily bars reconcile.

    Dated issuer nominal closes and cash distributions are independent controls,
    not replacement observations. The risk series still uses adjusted market
    closes from one source, and no issuer NAV is substituted.
    """
    for ticker, item in evidence.items():
        if ticker not in prices:
            continue
        expected = item['closes']
        ordered = sorted(day for day in expected if day <= cutoff)
        for i, day in enumerate(ordered):
            row = prices[ticker].get(day)
            cash = item['cash'].get(day, 0.)
            if (not row or row.get('symbol') != item['symbol']
                    or not math.isclose(row['close'], expected[day], rel_tol=0., abs_tol=.0001)
                    or not math.isclose(row['distribution'], cash, rel_tol=0., abs_tol=.0001)
                    or row['split'] != 1.):
                raise ValueError(f'Clôture ou distribution {ticker} non rapprochée avec l’émetteur le {day}')
            if i:
                previous = prices[ticker][ordered[i-1]]
                price_ratio = row['close'] / previous['close']
                cash_ratio = cash / previous['close']
                gross = row['adjusted_close'] / previous['adjusted_close']
                low, high = price_ratio + cash_ratio, price_ratio / (1. - cash_ratio)
                if not min(low, high)-.0002 <= gross <= max(low, high)+.0002:
                    raise ValueError(f'Rendement ajusté {ticker} non rapproché le {day}')


def reweight(analysis, retained, generated_at):
    """Recompute target risk on an unchanged, validated common source sample."""
    validate(retained)
    if retained.get('schema_version')!=2 or retained.get('status')!='current' or retained.get('window_start',retained['sample_start'])!=window_start(analysis):
        raise ValueError('Retained daily sample does not cover the requested window')
    out=deepcopy(retained);series=out['daily_series'];results={}
    for key in analysis['order']:
        weights=analysis['results'][key]['weights']
        if any(t not in series['returns'] for t in weights):raise ValueError('New daily position history required')
        values=[sum(w*series['returns'][t][i] for t,w in weights.items()) for i in range(out['observations'])]
        results[key]={'weights':deepcopy(weights),'var95':historical_var(values),**distribution_shape(values)}
    out.update(results=results,weights_signature=signature(analysis),weights_recomputed_at=generated_at)
    return validate(out)

def extend_retained(analysis, retained, prices, cutoff, generated_at, return_series=None):
    """Append completed sessions from the same source family to a valid sample."""
    validate(retained)
    return_series=return_series or {}
    tickers=sorted({ticker for key in analysis['order'] for ticker in analysis['results'][key]['weights']})
    if (retained.get('schema_version')!=2
            or retained.get('window_start',retained['sample_start'])!=window_start(analysis)
            or set(retained['daily_series']['returns'])!=set(tickers)):
        raise ValueError('Retained daily sample is incompatible with the requested extension')
    expected_basis={t:('issuer_nav_total_return' if t in return_series else MARKET_RETURN_BASIS) for t in tickers}
    if retained.get('return_basis')!=expected_basis:
        raise ValueError('Retained daily source basis differs from the extension source')
    old_end=date.fromisoformat(retained['as_of']);new_end=date.fromisoformat(cutoff)
    if new_end<=old_end:raise ValueError('Daily sample extension requires a later completed session')
    sessions=[];day=F.next_session(old_end)
    while day<=new_end:
        sessions.append(day.isoformat());day=F.next_session(day)
    out=deepcopy(retained);series=out['daily_series'];previous=old_end.isoformat();missing=[]
    base_index=series['session_indices'][-1]
    for offset,after in enumerate(sessions,1):
        available=all(after in return_series[t] if t in return_series
                      else previous in prices.get(t,{}) and after in prices.get(t,{}) for t in tickers)
        if not available:
            missing.append(after);previous=after;continue
        values={t:return_series[t][after] if t in return_series
                else prices[t][after]['adjusted_close']/prices[t][previous]['adjusted_close']-1 for t in tickers}
        if any(not math.isfinite(v) or abs(v)>.5 for v in values.values()):
            raise ValueError('Suspicious adjusted daily move; verify source/splits before publishing: '+after)
        series['dates'].append(after)
        series['session_indices'].append(base_index+offset)
        for ticker,value in values.items():series['returns'][ticker].append(value)
        previous=after
    if not series['dates'] or series['dates'][-1]!=cutoff:
        raise ValueError('Latest completed session missing from daily VaR extension')
    # Session indices count every expected session, including omitted ones.
    out.update(generated_at=generated_at,as_of=cutoff,sample_end=cutoff,
               observations=len(series['dates']),expected_observations=retained['expected_observations']+len(sessions),
               missing_sessions=sorted(set(retained.get('missing_sessions',[]))|set(missing)),
               weights_signature=signature(analysis),status='current',error=None)
    out['source_urls']=sorted(set(retained.get('source_urls',[])) |
        {p['source_url'] for t,rows in prices.items() if t not in return_series for p in rows.values()})
    results={}
    for key in analysis['order']:
        weights=analysis['results'][key]['weights']
        values=[sum(w*series['returns'][t][i] for t,w in weights.items()) for i in range(out['observations'])]
        results[key]={'weights':deepcopy(weights),'var95':historical_var(values),**distribution_shape(values)}
    out['results']=results
    return validate(out)

def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'data/fnb-daily-risk.json');parser.add_argument('--check',action='store_true');parser.add_argument('--cache',type=Path)
    args=parser.parse_args(argv)
    ledger=ROOT/'data/fnb-performance/days'
    if args.check:
        data=validate(json.loads(args.output.read_text()));verify_market_zeros(data,ledger)
        print('Validated actual one-session VaR:',data['observations'],'sessions,',len(data['results']),'series');return 0
    analysis=json.loads((ROOT/'data/fnb-analysis.json').read_text());cutoff=F.completed_session(datetime.now(ZoneInfo('America/Toronto'))).isoformat()
    old=json.loads(args.output.read_text()) if args.output.exists() else None
    issuer_close_quarantine=deepcopy((old or {}).get('issuer_close_quarantine',{}))
    if old:
        try:
            repaired=quarantine_market_conflicts(old,ledger)
            if repaired is not old:
                F.write(args.output,repaired)
            old=repaired
        except ValueError:
            # Do not reuse or write back a snapshot that failed the cross-check.
            old=None
    if old and old.get('schema_version')==2 and old.get('as_of')==cutoff and old.get('weights_signature')==signature(analysis) and old.get('shape_estimators')=='bias_corrected_fisher' and old.get('status')=='current':validate(old);print('Daily VaR already current:',cutoff);return 0
    try:
        config=json.loads((ROOT/'data/fnb-model.json').read_text());tickers={t for key in analysis['order'] for t in analysis['results'][key]['weights']}
        if old and old.get('schema_version')==2 and old.get('status')=='current' and old.get('as_of')==cutoff and old.get('shape_estimators')=='bias_corrected_fisher' and old.get('window_start',old['sample_start'])==window_start(analysis) and tickers<=old['daily_series']['returns'].keys():
            data=reweight(analysis,old,datetime.now(ZoneInfo('America/Toronto')).isoformat(timespec='seconds'))
            F.write(args.output,data);print('Daily risk recomputed from retained validated returns:',cutoff);return 0
        first=F.previous_trading_day(date.fromisoformat(window_start(analysis))-timedelta(days=1)).isoformat()
        print('Collecting',len(tickers),'CAD ETF histories:',first,'through',cutoff,flush=True)
        client=Client(args.cache)
        def collect_one(ticker):
            symbol=config['funds'][ticker]['quote_symbol']
            params={'period1':int(datetime.combine(date.fromisoformat(first),datetime.min.time(),F.TZ).timestamp()),
                    'period2':int(datetime.combine(date.fromisoformat(cutoff)+timedelta(days=1),datetime.min.time(),F.TZ).timestamp()),
                    'interval':'1d','events':'div,splits,capitalGains'}
            payload=client.json('https://query1.finance.yahoo.com/v8/finance/chart/'+quote(symbol)+'?'+urlencode(params))
            return ticker,F.parse_prices(payload,symbol,first,cutoff)
        with ThreadPoolExecutor(max_workers=4) as executor:prices=dict(executor.map(collect_one,sorted(tickers)))
        verify_issuer_close_quarantine(issuer_close_quarantine, prices, cutoff)
        # The quote feed has a documented gap in FEQT in spring 2024. Use
        # its issuer's complete daily total-return series for the whole fund
        # sample, rather than manufacturing closing prices or a splice.
        fund=client.json(FID+'fund/EN/FEQT')
        if fund.get('axisCode')!='FEQT' or fund['series']['L']['currency']!='CAD':raise ValueError('FEQT issuer identity mismatch')
        official=client.json(FID+'dailyPerformance/en/feqt?series=L');factors=official['dailyPerformanceBySeries']['L']
        end=date.fromisoformat(official['asOfDate']);first_official=end-timedelta(days=len(factors)-1)
        feqt={}
        for i,value in enumerate(factors):
            if value is None:continue
            if not isinstance(value,(int,float)) or not math.isfinite(value) or not .5<value<1.5:raise ValueError('Invalid official FEQT one-session factor')
            feqt[(first_official+timedelta(days=i)).isoformat()]=value-1
        generated_at=datetime.now(ZoneInfo('America/Toronto')).isoformat(timespec='seconds')
        if old and old.get('schema_version')==2 and old.get('as_of','')<cutoff:
            data=extend_retained(analysis,old,prices,cutoff,generated_at,{'FEQT':feqt})
        else:
            data=build(analysis,prices,cutoff,generated_at,{'FEQT':feqt})
        if issuer_close_quarantine:
            data['issuer_close_quarantine']=issuer_close_quarantine
        data=quarantine_market_conflicts(validate(data),ledger)
        verify_market_zeros(data,ledger);F.write(args.output,data)
        print('Daily VaR:',data['as_of'],data['status'],data['observations'],'common sessions;',len(data['results']),'series',flush=True)
        return int(data['status']!='current')
    except Exception as error:
        if old:
            old.update(status='stale',error=str(error)[:500]);F.write(args.output,old)
        print('Daily VaR collection unavailable:',str(error)[:1000],file=sys.stderr);return 1

if __name__=='__main__':raise SystemExit(main())

#!/usr/bin/env python3
"""Daily, equal-count breadth of disclosed ETF equity universes.

Backfill uses the current disclosed membership, not historical index membership.
Accepted dated aggregates are append-only. Missing quotes never become prices.
"""
import argparse
import calendar
from collections import Counter, defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from datetime import date, datetime, timedelta, timezone
import hashlib
import io
import json
import math
from pathlib import Path
import re
import threading
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlparse
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

try:
    from .fnb_sources import previous_trading_day as tsx_session
except ImportError:
    from fnb_sources import previous_trading_day as tsx_session

ROOT = Path(__file__).resolve().parents[1]
WINDOWS = [20, 50, 100, 200]
MIN_COVERAGE = .90
EEM_PRELIMINARY_COVERAGE = .80
MAX_LOCAL_LAG_DAYS = 3
HISTORY_YEARS = 10
RSI_PERIOD = 14
RSI_SOURCES = {
    'sp500': {'symbol':'^GSPC','label':'S&P 500 · indice en USD'},
    'tsx': {'symbol':'^GSPTSE','label':'TSX Composite · indice en CAD'},
    'europe': {'symbol':'IEUR','label':'IEUR · FNB représentatif en USD'},
    'emerging': {'symbol':'EEM','label':'EEM · FNB représentatif en USD'},
}
MARKETS = [
    {"id":"sp500", "name":"S&P 500", "index":"S&P 500", "proxy":"IVV", "product":"https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf", "minimum":450},
    {"id":"tsx", "name":"TSX Composite", "index":"S&P/TSX Capped Composite", "proxy":"XIC", "product":"https://www.blackrock.com/ca/investors/en/products/239837/ishares-sptsx-capped-composite-index-etf", "minimum":180},
    {"id":"europe", "name":"Europe", "index":"MSCI Europe IMI", "proxy":"IEUR", "product":"https://www.ishares.com/us/products/264617/ishares-core-msci-europe-etf", "minimum":700},
    {"id":"emerging", "name":"Marchés émergents", "index":"MSCI Emerging Markets", "proxy":"EEM", "product":"https://www.ishares.com/us/products/239637/ishares-msci-emerging-markets-etf", "minimum":700},
]

def us_session(day):
    # Regular equity sessions, not the overnight venue. NYSE calendar:
    # https://www.nyse.com/trade/hours-calendars
    def closed(d):
        y = d.year
        if d.weekday() >= 5:
            return True

        def weekday_in_month(m, weekday, n):
            first = date(y, m, 1)
            return first + timedelta(days=(weekday-first.weekday()) % 7 + 7*(n-1))

        def observed(m, n):
            actual = date(y, m, n)
            return actual + timedelta(days={5: -1, 6: 1}.get(actual.weekday(), 0))

        may_end = date(y, 5, 31)
        # Good Friday is also a regular TSX holiday, and the only regular
        # TSX holiday within its possible Gregorian date range.
        good_friday = (date(y, 3, 20) <= d <= date(y, 4, 23)
                       and d.weekday() == 4 and tsx_session(d) != d)
        new_year = date(y, 1, 1)
        if new_year.weekday() == 6:
            new_year += timedelta(days=1)
        return good_friday or d in {
            new_year, weekday_in_month(1, 0, 3), weekday_in_month(2, 0, 3),
            may_end-timedelta(days=may_end.weekday()), observed(7, 4),
            weekday_in_month(9, 0, 1), weekday_in_month(11, 3, 4), observed(12, 25),
        } or (y >= 2022 and d == observed(6, 19))

    while closed(day):
        day -= timedelta(days=1)
    return day


def completed_cutoffs(now):
    local = now.astimezone(ZoneInfo('America/Toronto'))
    day = local.date() - timedelta(days=int(local.hour < 19))
    us, ca = us_session(day).isoformat(), tsx_session(day).isoformat()
    # IEUR and EEM are US-listed publication anchors; their underlying
    # holdings still use the existing individual local-close lag rules.
    return {m['id']: ca if m['id'] == 'tsx' else us for m in MARKETS}


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False))
    temp.replace(path)

def years_before(day, years):
    d=date.fromisoformat(day);year=d.year-years
    return date(year,d.month,min(d.day,calendar.monthrange(year,d.month)[1])).isoformat()

def fetch(url, timeout=16):
    with urlopen(Request(url, headers={"User-Agent":"Mozilla/5.0 SAVY market research", "Accept":"application/json,text/csv,text/html"}), timeout=timeout) as response:
        return response.read().decode('utf-8-sig')

def number(value):
    try: return float(str(value).replace(',', '').replace('\u00a0', '').strip())
    except (ValueError, TypeError): return 0.

def yahoo_symbol(row):
    ticker = row.get('Ticker', '').strip().upper()
    country, exchange = row.get('Location', '').strip(), row.get('Exchange', '').strip()
    if not ticker or ticker in {'-', 'NULL'}: return None
    ticker = ticker.replace(' ', '-')
    if 'Toronto' in exchange or exchange=='TSX':return ticker.replace('.','-')+'.TO'
    if country == 'United States' or exchange in {'NASDAQ','NYSE','New York Stock Exchange Inc.','Nyse Mkt Llc','NYSE Arca'}: return ticker.replace('.', '-')
    if country == 'Canada': return ticker.replace('.', '-') + '.TO'
    if country == 'China':
        if 'Hong Kong' in exchange: return ticker.zfill(4) + '.HK' if ticker.isdigit() else None
        if ticker.isdigit(): return ticker.zfill(6) + ('.SS' if 'Shanghai' in exchange else '.SZ' if 'Shenzhen' in exchange else '') or None
        return None
    if country == 'Hong Kong': return ticker.zfill(4) + '.HK' if ticker.isdigit() else ticker + '.HK'
    if country == 'Taiwan': return ticker + ('.TWO' if 'Gretai' in exchange or 'Taipei' in exchange else '.TW')
    if country in {'Korea (South)', 'South Korea'}: return ticker.zfill(6) + ('.KQ' if 'Kosdaq' in exchange else '.KS')
    suffixes = {'United Kingdom':'.L','Switzerland':'.SW','France':'.PA','Germany':'.DE','Netherlands':'.AS',
        'Italy':'.MI','Sweden':'.ST','Denmark':'.CO','Finland':'.HE','Norway':'.OL','Spain':'.MC',
        'Belgium':'.BR','Portugal':'.LS','Ireland':'.IR','Austria':'.VI','Greece':'.AT','Poland':'.WA',
        'India':'.NS','Brazil':'.SA','Mexico':'.MX','South Africa':'.JO','Indonesia':'.JK',
        'Malaysia':'.KL','Thailand':'.BK','Philippines':'.PS','Turkey':'.IS','Saudi Arabia':'.SR',
        'Qatar':'.QA','Hungary':'.BD','Czech Republic':'.PR','Chile':'.SN','Peru':'.LM','Kuwait':'.KW',
        'Egypt':'.CA','Pakistan':'.KA','Colombia':'.CL'}
    if country == 'United Arab Emirates': return ticker + '.AE' if 'Dubai' in exchange else None
    if country not in suffixes: return None
    if country == 'United Kingdom': ticker = ticker.rstrip('.').replace('.', '-')
    if country in {'Sweden','Denmark'}: ticker = ticker.replace('.', '-').replace('/', '-')
    if country == 'Thailand': ticker = ticker.replace('.R','-R')
    if country == 'Turkey': ticker = re.sub(r'\.E$', '', ticker)
    if country == 'Mexico': ticker = ticker.rstrip('*')
    if country == 'India' and ticker == 'BAJAJ.AUTO': ticker = 'BAJAJ-AUTO'
    if country == 'Malaysia' and not ticker.isdigit(): return None
    return ticker + suffixes[country]

def parse_holdings(body, minimum):
    if body.lstrip().startswith('<'): raise ValueError('Issuer returned HTML instead of holdings CSV')
    lines = body.splitlines()
    header = next((i for i, line in enumerate(lines) if line.startswith('Ticker,')), None)
    if header is None: raise ValueError('Holdings header missing')
    dated = None
    for line in lines[:header]:
        cols = next(csv.reader([line]))
        if cols and 'holdings as of' in cols[0].lower() and len(cols)>1:
            for pattern in ['%b %d, %Y','%d %b %Y','%Y-%m-%d']:
                try: dated = datetime.strptime(cols[1].strip(), pattern).date().isoformat(); break
                except ValueError: pass
    if not dated: raise ValueError('Holdings date missing')
    holdings = {}
    for row in csv.DictReader(lines[header:]):
        if row.get('Asset Class') != 'Equity' or number(row.get('Market Value')) <= 0: continue
        key = (row.get('ISIN') or '|'.join(row.get(k,'') for k in ['Ticker','Name','Location','Exchange'])).strip()
        if not key: continue
        holdings[key] = {"ticker":row['Ticker'], "name":row.get('Name',''), "country":row.get('Location',''),
            "symbol":yahoo_symbol(row), "currency":row.get('Market Currency') or row.get('Currency') or ''}
    if len(holdings) < minimum: raise ValueError(f'Incomplete holdings: {len(holdings)} equities, minimum {minimum}')
    return dated, list(holdings.values())

def collect_holdings(definition, cutoff):
    product = definition['product']
    if definition['proxy'] == 'XIC':
        url = product + '/1464253357814.ajax?' + urlencode({'fileType':'csv','fileName':'XIC_holdings','dataType':'fund'})
    else:
        page = fetch(product)
        urls = re.findall(r'"contentUrl"\s*:\s*"([^"<>]+latest-holdings\.csv)"', page)
        if not urls: raise ValueError('Official latest-holdings.csv link missing')
        url = urls[0]
        if urlparse(url).hostname not in {'www.ishares.com','www.blackrock.com'}: raise ValueError('Unexpected holdings destination')
    dated, holdings = parse_holdings(fetch(url), definition['minimum'])
    age = (date.fromisoformat(cutoff)-date.fromisoformat(dated)).days
    if age < 0 or age > 10: raise ValueError('Holdings publication is future-dated or more than 10 days old')
    # Bursa issuer tickers are alphabetic, while this quote feed uses numerical
    # codes. Require an exact ticker match on the local equity exchange.
    missing=[h for h in holdings if not h['symbol'] and h['country']=='Malaysia']
    with ThreadPoolExecutor(max_workers=4) as executor:
        for holding,symbol in zip(missing,executor.map(resolve_malaysia_symbol,missing)):
            holding['symbol']=symbol
    return dated, holdings, url

def resolve_malaysia_symbol(holding):
    try:
        url='https://query1.finance.yahoo.com/v1/finance/search?'+urlencode({'q':holding['ticker'],'quotesCount':6,'newsCount':0})
        matches=[q['symbol'] for q in json.loads(fetch(url,10)).get('quotes',[])
                 if q.get('exchange')=='KLS' and q.get('quoteType')=='EQUITY'
                 and q.get('shortname','').upper()==holding['ticker'].upper()
                 and re.fullmatch(r'\d+\.KL',q.get('symbol',''))]
        return matches[0] if len(set(matches))==1 else None
    except (HTTPError,ValueError,OSError):return None

def parse_prices(payload, symbol, cutoff, minimum=20):
    rows = payload.get('chart', {}).get('result') or []
    if len(rows) != 1: raise ValueError('Quote series missing')
    row = rows[0]
    if row.get('meta',{}).get('symbol','').upper() != symbol.upper(): raise ValueError('Quote symbol mismatch')
    series = row.get('indicators',{}).get('adjclose') or []
    prices = series[0].get('adjclose',[]) if series else []
    times = row.get('timestamp',[])
    if len(times) != len(prices): raise ValueError('Adjusted close length mismatch')
    zone = ZoneInfo(row['meta'].get('exchangeTimezoneName','UTC'))
    points = {}
    for stamp, value in zip(times, prices):
        day = datetime.fromtimestamp(stamp, zone).date().isoformat()
        if day > cutoff: continue
        if value is not None and (isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value<=0): value=None
        points[day] = value
    if sum(v is not None for v in points.values()) < minimum: raise ValueError('Insufficient adjusted closes')
    return sorted(points.items())

def merge_adjusted(old, recent):
    before=dict(old); after=dict(recent)
    common=sorted(d for d in before.keys() & after.keys() if before[d] is not None and after[d] is not None)
    if len(common)<5: raise ValueError('Insufficient overlap to align adjusted prices')
    first=common[0];scale=after[first]/before[first]
    if not math.isfinite(scale) or not .001<scale<1000: raise ValueError('Invalid adjustment bridge')
    merged={d:(v*scale if v is not None else None) for d,v in before.items() if d<min(after)}
    merged.update(after)
    return sorted(merged.items())[-4200:]


def stock_prices(symbol, cutoff, cache, stop):
    if stop.is_set(): return None
    path = cache / (hashlib.sha256(symbol.encode()).hexdigest()+'.json')
    old = json.loads(path.read_text()) if path.exists() else None
    requested_start=(date.fromisoformat(years_before(cutoff,HISTORY_YEARS))-timedelta(days=400)).isoformat()
    long_cache=bool(old and old.get('history_start_requested','9999')<=requested_start)
    last_observed=max((d for d,v in (old or {}).get('history',[]) if v is not None),default='')
    if old and long_cache and old.get('symbol') == symbol and old.get('cutoff') == cutoff and last_observed>=cutoff: return old['history']
    recent=bool(old and long_cache and old.get('symbol')==symbol and 0<=(date.fromisoformat(cutoff)-date.fromisoformat(old['cutoff'])).days<=20)
    params={'interval':'1d','events':'div,splits','includeAdjustedClose':'true'}
    if recent:params['range']='1mo'
    else:
        params['period1']=int(datetime.combine(date.fromisoformat(requested_start),datetime.min.time(),timezone.utc).timestamp())
        params['period2']=int(datetime.combine(date.fromisoformat(cutoff)+timedelta(days=1),datetime.min.time(),timezone.utc).timestamp())
    url='https://query1.finance.yahoo.com/v8/finance/chart/'+quote(symbol,safe='')+'?'+urlencode(params)
    try:
        payload=json.loads(fetch(url,16));history=parse_prices(payload,symbol,cutoff,5 if recent else 20)
        if recent: history=merge_adjusted(old['history'],history)
    except HTTPError as error:
        if error.code == 429: stop.set()
        raise
    meta=payload['chart']['result'][0]['meta'];first_trade=meta.get('firstTradeDate')
    first_date=datetime.fromtimestamp(first_trade,ZoneInfo(meta.get('exchangeTimezoneName','UTC'))).date().isoformat() if isinstance(first_trade,(int,float)) else (old or {}).get('first_trade_date')
    atomic_json(path,{'symbol':symbol,'cutoff':cutoff,'history':history,'history_start_requested':old['history_start_requested'] if recent else requested_start,'first_trade_date':first_date,'quote_currency':meta.get('currency')})
    return history

def breadth_history(holdings, histories, cutoff, composition_date, coverage=MIN_COVERAGE, first_trade_dates=None, history_start=None):
    # The global observation uses each market's latest actual local close.
    # Carry indicator states across short exchange holidays; never repeat a
    # price in a stock's SMA window. Explicit null quotes reset that window.
    first_trade_dates=first_trade_dates or {}
    days = sorted({day for h in holdings for day,_ in histories.get(h['symbol'],[])
                   if day<=cutoff and date.fromisoformat(day).weekday()<5})
    counts = {d:{str(w):[0,0,0] for w in WINDOWS} for d in days}
    for holding in holdings:
        points=histories.get(holding['symbol'])
        if not points: continue
        queues={w:deque() for w in WINDOWS}; totals={w:0. for w in WINDOWS}
        states=[]
        for day,value in points:
            if day>cutoff: continue
            state={str(w):None for w in WINDOWS}
            if value is None:
                queues={w:deque() for w in WINDOWS}; totals={w:0. for w in WINDOWS}
            else:
                for w in WINDOWS:
                    q=queues[w];q.append(value);totals[w]+=value
                    if len(q)>w:totals[w]-=q.popleft()
                    if len(q)==w:state[str(w)]=value-totals[w]/w>max(1e-12,abs(value)*1e-12)
            states.append((day,state))
        index=-1
        for day in days:
            if first_trade_dates.get(holding['symbol'],'')>day:continue
            while index+1<len(states) and states[index+1][0]<=day:index+=1
            if index<0:continue
            local_day,state=states[index];lag=(date.fromisoformat(day)-date.fromisoformat(local_day)).days
            if lag>MAX_LOCAL_LAG_DAYS:continue
            for w,value in state.items():
                if value is None:continue
                counts[day][w][0]+=int(value);counts[day][w][1]+=1;counts[day][w][2]+=int(lag>0)
    size=len(holdings);result=[]
    for day,groups in sorted(counts.items()):
        if history_start and day<history_start:continue
        # Exclude a current constituent before its first quoted date stated by
        # the feed. Unknown listing dates remain in the expected cohort. This
        # is a survivor cohort, never historical official index membership.
        active=sum(not first_trade_dates.get(h['symbol']) or first_trade_dates[h['symbol']]<=day for h in holdings)
        values={str(w):round(groups[str(w)][0]/groups[str(w)][1]*100,4) if groups[str(w)][1]>0 and groups[str(w)][1]>=active*coverage else None for w in WINDOWS}
        result.append({'date':day,'values':values,'above':{w:c[0] for w,c in groups.items()},'eligible':{w:c[1] for w,c in groups.items()},
            'lagged':{w:c[2] for w,c in groups.items()},'universe':active,'current_universe':size,'composition_date':composition_date,'kind':'reconstructed','cohort_basis':'current_members_first_quoted_by_date'})
    return result


def eem_preliminary(history, published, cutoff):
    # Keep the 90% series intact. A near-complete new date can be shown
    # separately, without assuming that missing constituents follow the sample.
    current = max((p['date'] for p in published if all(v is not None for v in p['values'].values())), default='')
    start = (date.fromisoformat(cutoff) - timedelta(days=30)).isoformat()
    result = []
    for p in history:
        if not start <= p['date'] <= cutoff or p['date'] <= current:
            continue
        total = p['universe']
        windows = {}
        for w in map(str, WINDOWS):
            a, n, lag = p['above'][w], p['eligible'][w], p['lagged'][w]
            if total and n >= total * EEM_PRELIMINARY_COVERAGE and n - lag >= total * .5:
                windows[w] = {'above':a, 'eligible':n, 'lagged':lag,
                              'value':round(100*a/n,4),
                              'lower':round(100*a/total,4),
                              'upper':round(100*(a+total-n)/total,4)}
        if windows:
            result.append({'date':p['date'],'universe':total,
                           'composition_date':p['composition_date'],'windows':windows})
    return result


def breadth_coverage_diagnostics(holdings, histories, cutoff, first_trade_dates):
    # Explain missing eligibility on this date without changing price acceptance,
    # window lengths, coverage, fallback, or what is published.
    cutoff_date = date.fromisoformat(cutoff)
    counts = Counter()
    missing_by_country = defaultdict(Counter)
    examples = defaultdict(list)
    for h in holdings:
        symbol = h.get('symbol')
        if first_trade_dates.get(symbol, '') > cutoff:
            continue
        counts['universe'] += 1
        if not symbol:
            reason, last_date = 'unmapped_symbol', None
        else:
            series = histories.get(symbol, ())
            prior = iter((d, price) for d, price in reversed(series) if d <= cutoff)
            last_date, price = next(prior, (None, None))
            if last_date is None:
                reason = 'no_quote_series'
            elif (cutoff_date - date.fromisoformat(last_date)).days > MAX_LOCAL_LAG_DAYS:
                reason = 'local_close_too_old'
            elif price is None:
                reason = 'latest_adjusted_close_null'
            else:
                n = 1
                for _, value in prior:
                    if value is None or n == max(WINDOWS):
                        break
                    n += 1
                for w in WINDOWS:
                    if n >= w:
                        counts[str(w)] += 1
                if n >= max(WINDOWS):
                    continue
                reason = 'insufficient_consecutive_closes'
        country = h.get('country') or 'unknown'
        missing_by_country[country][reason] += 1
        if len(examples[reason]) < 6:
            examples[reason].append({'symbol': symbol or h.get('ticker'), 'country': country, 'latest_local_date': last_date})
    return {'date': cutoff, 'universe': counts['universe'],
            'eligible': {str(w): counts[str(w)] for w in WINDOWS},
            'sma200_missing_by_country': dict(sorted(missing_by_country.items())),
            'examples': dict(examples)}


def rsi_history(points, start, period=RSI_PERIOD):
    out=[];previous=None;gains=[];losses=[];avg_gain=avg_loss=None
    for day,value in points:
        if value is None:
            previous=None;gains=[];losses=[];avg_gain=avg_loss=None
            if day>=start:out.append({'date':day,'value':None})
            continue
        emitted=False
        if previous is not None:
            change=value-previous;gain=max(change,0.);loss=max(-change,0.)
            if avg_gain is None:
                gains.append(gain);losses.append(loss)
                if len(gains)==period:avg_gain=sum(gains)/period;avg_loss=sum(losses)/period
            else:avg_gain=(avg_gain*(period-1)+gain)/period;avg_loss=(avg_loss*(period-1)+loss)/period
            if avg_gain is not None and day>=start:
                rsi=50. if avg_gain==avg_loss==0 else 100. if avg_loss==0 else 100-100/(1+avg_gain/avg_loss)
                out.append({'date':day,'value':round(rsi,4)})
                emitted=True
        if day>=start and not emitted:out.append({'date':day,'value':None})
        previous=value
    return out

def validate(data):
    if data.get('schema_version')!=1 or data.get('windows')!=WINDOWS or [m['id'] for m in data.get('markets',[])]!=[m['id'] for m in MARKETS]:raise ValueError('Invalid breadth schema')
    for market in data['markets']:
        seen=set();previous_date=''
        if market.get('status') not in {'current','stale','unavailable'}:raise ValueError('Invalid source status')
        for p in market.get('rsi_history',[]):
            date.fromisoformat(p['date']);v=p['value']
            if p['date']<=previous_date or p['date']>data['expected_cutoff'] or v is not None and (not isinstance(v,(int,float)) or not math.isfinite(v) or not 0<=v<=100):raise ValueError('Invalid dated RSI value')
            previous_date=p['date']
        previous_date=''
        prior_estimate=''
        accepted=max((p['date'] for p in market.get('history',[]) if all(v is not None for v in p['values'].values())),default='')
        for p in market.get('preliminary',[]):
            date.fromisoformat(p['date']); date.fromisoformat(p['composition_date'])
            total=p['universe']
            if market['id']!='emerging' or not max(accepted,prior_estimate)<p['date']<=data['expected_cutoff'] or not isinstance(total,int) or total<=0 or not p['windows']:
                raise ValueError('Invalid preliminary breadth date or universe')
            prior_estimate=p['date']
            for w,v in p['windows'].items():
                a,n,lag=v['above'],v['eligible'],v['lagged']
                if w not in map(str,WINDOWS) or not all(type(x) is int for x in (a,n,lag)) or not 0<=a<=n<=total or not 0<=lag<=n or n<total*EEM_PRELIMINARY_COVERAGE or n-lag<total*.5:
                    raise ValueError('Invalid preliminary breadth coverage')
                for key, fraction in [('value',a/n),('lower',a/total),('upper',(a+total-n)/total)]:
                    if not math.isfinite(v[key]) or abs(v[key]-100*fraction)>.0001:
                        raise ValueError('Invalid preliminary breadth estimate')
        for point in market.get('history',[]):
            date.fromisoformat(point['date'])
            if point['date'] in seen or point['date']<=previous_date or point['date']>data['expected_cutoff']:raise ValueError('Duplicate, unordered or future breadth date')
            seen.add(point['date']);previous_date=point['date']
            for w in map(str,WINDOWS):
                value=point['values'][w];a=point['above'][w];n=point['eligible'][w]
                if not 0<=a<=n<=point['universe']:raise ValueError('Invalid breadth denominator')
                if not 0<=point.get('lagged',{}).get(w,0)<=n:raise ValueError('Invalid lagged-close count')
                if value is not None and (n<point['universe']*MIN_COVERAGE or abs(value-a/n*100)>.0001):raise ValueError('Invalid breadth percentage')
    return data

def source_is_current(market, cutoff):
    rsi = market.get('rsi_history') or []
    return (market.get('status') == 'current' and market.get('latest_date') == cutoff
        and market.get('rsi_status') == 'current' and bool(rsi)
        and rsi[-1]['date'] == cutoff and rsi[-1].get('value') is not None)


def merge_accepted_history(prior, calculated, seed_date=None, baseline=()):
    # A complete daily aggregate after the audited seed is an accepted record,
    # even if an older collector left its `reconstructed` label on it because
    # the following session was incomplete. Never recalculate those records.
    frozen = {p['date']:json.loads(json.dumps(p)) for p in prior
        if p.get('kind')!='reconstructed' or seed_date and p['date']>seed_date
        and all(v is not None for v in p['values'].values())}
    for point in baseline:
        frozen[point['date']]=json.loads(json.dumps(point))
    for point in frozen.values():
        if seed_date and point['date']>seed_date and all(v is not None for v in point['values'].values()):
            point['kind']='dated_snapshot'
    for point in calculated:
        if point['date'] not in frozen:frozen[point['date']]=point
    return [frozen[d] for d in sorted(frozen)]


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,default=ROOT/'data/market-breadth.json');parser.add_argument('--cache',type=Path,default=ROOT/'.cache/market-breadth');parser.add_argument('--check',action='store_true');parser.add_argument('--workers',type=int,default=12);parser.add_argument('--due',action='store_true')
    args=parser.parse_args(argv)
    if args.check:validate(json.loads(args.output.read_text()));print('Validated four breadth universes and daily SMA counts');return 0
    now=datetime.now(ZoneInfo('America/Toronto'))
    cutoffs=completed_cutoffs(now);global_cutoff=max(cutoffs.values())
    previous=json.loads(args.output.read_text()) if args.output.exists() else {};old={m['id']:m for m in previous.get('markets',[])}
    baseline_file=ROOT/'data/market-breadth-accepted-baseline.json'
    baseline=json.loads(baseline_file.read_text()) if baseline_file.exists() else {}
    if baseline and (baseline.get('schema_version')!=1 or baseline.get('method_version')!='current_survivor_cohort_v2' or not re.fullmatch(r'[0-9a-f]{40}',baseline.get('source_commit',''))):
        raise ValueError('Invalid accepted breadth baseline')
    seed_date=baseline.get('seed_revised_at') or next((r['revised_at'][:10] for r in reversed(previous.get('history_revisions',[])) if r.get('to_method')=='current_survivor_cohort_v2'),None)
    if args.due:
        print('false' if previous.get('expected_cutoff')==global_cutoff and previous.get('method_version')=='current_survivor_cohort_v2' and all(source_is_current(old.get(m['id'],{}),cutoffs[m['id']]) for m in MARKETS) else 'true');return 0
    result={'schema_version':1,'generated_at':now.isoformat(timespec='seconds'),'expected_cutoff':global_cutoff,'windows':WINDOWS,'minimum_coverage':MIN_COVERAGE,
        'max_local_lag_days':MAX_LOCAL_LAG_DAYS,'history_years':HISTORY_YEARS,'history_start':years_before(global_cutoff,HISTORY_YEARS),'rsi_period':RSI_PERIOD,'method_version':'current_survivor_cohort_v2','history_revisions':previous.get('history_revisions',[]),
        'method':'Nombre de titres au-dessus de leur propre SMA en séances locales, sans pondération. Cohorte historique des composantes courantes dont la première cotation indiquée par Yahoo précède la date; dates inconnues conservées au dénominateur de couverture. Historique reconstitué avec biais de survivance, pas les membres historiques officiels des indices. Couverture minimale 90 % de cette cohorte; effectifs variables affichés. Dernière clôture locale depuis 3 jours calendaires maximum; aucun prix répété dans les SMA. Cours ajustés Yahoo Finance. Univers iShares / BlackRock.', 'markets':[]}
    args.cache.mkdir(parents=True,exist_ok=True)
    universes={};all_symbols=set()
    for definition in MARKETS:
        try:
            dated,holdings,url=collect_holdings(definition,cutoffs[definition['id']])
            prior_count=old.get(definition['id'],{}).get('universe_size')
            if prior_count and abs(len(holdings)/prior_count-1)>.15:raise ValueError('Unexpected change of more than 15% in disclosed equity count')
            universes[definition['id']]=(dated,holdings,url)
            all_symbols.update(h['symbol'] for h in holdings if h['symbol']);print(definition['id'],dated,len(holdings),'equities',flush=True)
        except Exception as error:universes[definition['id']]=str(error);print(definition['id'],'holdings unavailable:',str(error)[:180],flush=True)
    all_symbols.update(r['symbol'] for r in RSI_SOURCES.values())
    histories={};failures=[];stop=threading.Event()
    with ThreadPoolExecutor(max_workers=max(1,min(args.workers,16))) as executor:
        futures={executor.submit(stock_prices,symbol,global_cutoff,args.cache,stop):symbol for symbol in sorted(all_symbols)}
        for index,future in enumerate(as_completed(futures),1):
            symbol=futures[future]
            try:
                points=future.result()
                if points:histories[symbol]=points
            except Exception as error:failures.append([symbol,str(error)[:100]])
            if index%100==0:print(index,'/',len(futures),'quotes;',len(histories),'valid;',len(failures),'failed',flush=True)
    first_trade_dates={}
    for symbol in histories:
        saved=json.loads((args.cache/(hashlib.sha256(symbol.encode()).hexdigest()+'.json')).read_text())
        if saved.get('first_trade_date'):first_trade_dates[symbol]=saved['first_trade_date']
    for definition in MARKETS:
        key=definition['id'];cutoff=cutoffs[key];prior=old.get(key,{});entry=universes[key]
        preserved=[p for p in baseline.get('markets',{}).get(key,[]) if p['date']<=cutoff]
        item={**prior,**definition,'history':merge_accepted_history(prior.get('history',[]),prior.get('history',[]),seed_date,preserved)}
        if key == 'emerging' and prior.get('history'):
            # Do not revise an already presented observation, even an older
            # reconstructed point with only some of the four windows.
            item['history'] = prior['history']
        source=RSI_SOURCES[key];rsi=rsi_history([p for p in histories.get(source['symbol'],[]) if p[0]<=cutoff],result['history_start'])
        item.update(rsi_symbol=source['symbol'],rsi_label=source['label'],rsi_source_url='https://finance.yahoo.com/quote/'+quote(source['symbol'],safe='')+'/history/',rsi_history=rsi or prior.get('rsi_history',[]),rsi_status='current' if rsi and rsi[-1]['value'] is not None and rsi[-1]['date']==cutoff else 'stale')
        try:
            if isinstance(entry,str):raise ValueError(entry)
            dated,holdings,url=entry;history=breadth_history(holdings,histories,cutoff,dated,first_trade_dates=first_trade_dates,history_start=result['history_start'])
            complete=[p for p in history if all(v is not None for v in p['values'].values())]
            if not complete or complete[-1]['date'] != cutoff:
                candidate = next((p for p in reversed(history) if p['date'] == cutoff), None)
                print('breadth cutoff coverage', key, json.dumps(
                    {'holdings_date': dated, 'cutoff': cutoff,
                     'last_complete': complete[-1]['date'] if complete else None,
                     'candidate': {field: candidate[field] for field in ('universe','eligible','lagged','values')} if candidate else None},
                    sort_keys=True), flush=True)
                if key == 'emerging':
                    print('EEM missing quote coverage', json.dumps(
                        breadth_coverage_diagnostics(holdings, histories, cutoff, first_trade_dates),
                        sort_keys=True), flush=True)
            if key == 'emerging':
                archived = item['history']
                archive_end = archived[-1]['date'] if archived else ''
                fresh = [dict(p,kind='dated_snapshot' if p['date']==cutoff else 'reconstructed')
                         for p in complete if p['date']>archive_end]
                published = [*archived,*fresh]
                recent_estimates = eem_preliminary(history,published,cutoff)
                latest_complete=max((p['date'] for p in published if all(v is not None for v in p['values'].values())),default=None)
                current=latest_complete==cutoff
                item.update(history=published,preliminary=recent_estimates,holdings_date=dated,holdings_url=url,
                            universe_size=len(holdings),quote_series=sum(h['symbol'] in histories for h in holdings),
                            latest_date=latest_complete,status='current' if current else 'stale' if archived else 'unavailable',
                            error=None if current else 'Relevé validé en attente au '+cutoff+'.')
                result['markets'].append(item)
                print(key,item['status'],item['latest_date'],len(published),'points;',len(recent_estimates),'preliminary',flush=True)
                continue
            if not complete:raise ValueError('Insufficient complete coverage across the four SMAs')
            latest=complete[-1]['date']
            if (date.fromisoformat(cutoff)-date.fromisoformat(latest)).days>5:raise ValueError('Latest complete observation is stale')
            # Dated observations stay frozen. Reconstructed seed history can
            # be extended using the explicitly versioned survivor cohort.
            merged=merge_accepted_history(item['history'],history,seed_date,preserved)
            frozen={p['date']:p for p in merged}
            latest=max(p['date'] for p in frozen.values() if all(v is not None for v in p['values'].values()))
            current=latest==cutoff
            item.update(history=[frozen[d] for d in sorted(frozen)],holdings_date=dated,holdings_url=url,universe_size=len(holdings),quote_series=len([h for h in holdings if h['symbol'] in histories]),latest_date=latest,status='current' if current else 'stale',error=None if current else 'Dernier relevé validé au '+latest+'; observation du '+cutoff+' en attente.')
            # The latest point is a dated aggregate; earlier initial backfill
            # remains explicitly reconstructed and is never relabelled PIT.
            frozen[latest]['kind']='dated_snapshot'
        except Exception as error:item.update(status='stale' if item['history'] else 'unavailable',error=str(error)[:220],latest_date=item['history'][-1]['date'] if item['history'] else None)
        result['markets'].append(item);print(key,item['status'],item['latest_date'],len(item['history']),'points',flush=True)
    result['quote_failures_count']=len(failures);result['rate_limited']=stop.is_set()
    validate(result);atomic_json(args.output,result)
    return 0 if all(source_is_current(m,cutoffs[m['id']]) for m in result['markets']) else 1

if __name__=='__main__':raise SystemExit(main())

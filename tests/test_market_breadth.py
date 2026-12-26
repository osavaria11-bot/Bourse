import copy
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from scripts import collect_market_breadth as B

class BreadthTests(unittest.TestCase):
    def test_cutoffs_respect_separate_us_and_canadian_holidays(self):
        def observed(utc):
            return B.completed_cutoffs(datetime.fromisoformat(utc))
        christmas = dict.fromkeys(('sp500', 'tsx', 'europe', 'emerging'), '2026-12-24')
        self.assertEqual(observed('2026-12-26T12:45:00+00:00'), christmas)
        self.assertEqual(observed('2026-12-28T23:59:59+00:00'), christmas)
        self.assertEqual(observed('2026-12-29T00:45:00+00:00'), {
            **christmas, 'sp500': '2026-12-28', 'europe': '2026-12-28', 'emerging': '2026-12-28',
        })
        self.assertEqual(observed('2027-01-02T13:00:00+00:00')['sp500'], '2026-12-31')
        self.assertEqual(observed('2027-11-26T01:00:00+00:00')['sp500'], '2027-11-24')
        self.assertEqual(observed('2027-11-26T01:00:00+00:00')['tsx'], '2027-11-25')
        self.assertEqual(observed('2028-01-01T02:00:00+00:00')['sp500'], '2027-12-31')
        self.assertEqual(observed('2027-03-27T02:00:00+00:00')['sp500'], '2027-03-25')

    def test_counts_are_equal_weighted_and_use_each_stocks_own_sma(self):
        from datetime import date,timedelta
        dates=[(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(220)]
        holdings=[{'symbol':'A'},{'symbol':'B'}]
        histories={'A':list(zip(dates,range(1,221))),'B':list(zip(dates,range(220,0,-1)))}
        rows=B.breadth_history(holdings,histories,dates[-1],dates[-1]);last=rows[-1]
        self.assertEqual(last['values'],{str(w):50. for w in B.WINDOWS})
        self.assertEqual(last['eligible'],{str(w):2 for w in B.WINDOWS})
        self.assertEqual(last['above'],{str(w):1 for w in B.WINDOWS})
        self.assertIsNone(next(r for r in rows if r['date']==dates[100])['values']['200'])

    def test_preliminary_eem_excludes_old_dates_and_stale_or_sparse_windows(self):
        def point(day):
            windows=list(map(str,B.WINDOWS))
            return {'date':day,'values':dict.fromkeys(windows,None),'universe':100,
                'composition_date':'2026-12-02',
                'above':dict(zip(windows,[44,35,36,36])),
                'eligible':dict(zip(windows,[80,79,90,90])),
                'lagged':dict(zip(windows,[10,0,41,40]))}
        accepted={'date':'2026-12-02','values':{str(w):50 for w in B.WINDOWS}}
        rows=B.eem_preliminary([point('2026-12-02'),point('2026-12-03')],[accepted],'2026-12-03')
        self.assertEqual(len(rows),1)
        self.assertEqual(set(rows[0]['windows']),{'20','200'})
        self.assertEqual(rows[0]['windows']['20'], {'above':44,'eligible':80,'lagged':10,'value':55,'lower':44,'upper':64})

    def test_insufficient_coverage_is_missing_not_zero(self):
        from datetime import date,timedelta
        dates=[(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(220)]
        rows=B.breadth_history([{'symbol':str(i)} for i in range(10)],{'0':list(zip(dates,range(1,221)))},dates[-1],dates[-1])
        self.assertTrue(all(v is None for v in rows[-1]['values'].values()))
        self.assertEqual(rows[-1]['eligible']['200'],1)

    def test_missing_close_resets_sma_window_and_equality_does_not_count_above(self):
        from datetime import date,timedelta
        dates=[(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(221)]
        series=list(zip(dates,[10.]*221));series[-10]=(dates[-10],None)
        rows=B.breadth_history([{'symbol':'A'}],{'A':series},dates[-1],dates[-1])
        self.assertTrue(all(v is None for v in rows[-1]['values'].values()))
        first=next(r for r in rows if r['eligible']['200']);self.assertEqual(first['values']['200'],0.)
        flat=B.breadth_history([{'symbol':'A'}],{'A':list(zip(dates,[.1]*len(dates)))},dates[-1],dates[-1]);self.assertEqual(flat[-1]['values']['200'],0.)

    def test_exchange_mapping_handles_share_classes_and_adr_listings(self):
        self.assertEqual(B.yahoo_symbol({'Ticker':'WCN','Location':'United States','Exchange':'Toronto Stock Exchange'}),'WCN.TO')
        self.assertEqual(B.yahoo_symbol({'Ticker':'BRK.B','Location':'United States'}),'BRK-B')
        self.assertEqual(B.yahoo_symbol({'Ticker':'700','Location':'China','Exchange':'Hong Kong Exchanges And Clearing Ltd'}),'0700.HK')
        self.assertEqual(B.yahoo_symbol({'Ticker':'BABA','Location':'China','Exchange':'New York Stock Exchange Inc.'}),'BABA')
        self.assertEqual(B.yahoo_symbol({'Ticker':'BT.A','Location':'United Kingdom'}),'BT-A.L')
        self.assertEqual(B.yahoo_symbol({'Ticker':'005930','Location':'Korea (South)','Exchange':'Korea Exchange (Stock Market)'}),'005930.KS')
        self.assertEqual(B.yahoo_symbol({'Ticker':'DELTA.R','Location':'Thailand'}),'DELTA-R.BK')
        self.assertEqual(B.yahoo_symbol({'Ticker':'ASELS.E','Location':'Turkey'}),'ASELS.IS')
        self.assertEqual(B.yahoo_symbol({'Ticker':'NU','Location':'Brazil','Exchange':'NYSE'}),'NU')
        self.assertIsNone(B.yahoo_symbol({'Ticker':'-','Location':'Canada'}))

    def test_local_holiday_carries_indicator_not_prices_and_expires_after_three_days(self):
        from datetime import date,timedelta
        dates=[];day=date(2025,12,1)
        while day<=date(2026,10,26):
            if day.weekday()<5:dates.append(day.isoformat())
            day+=timedelta(days=1)
        bdates=[d for d in dates if d<='2026-10-22']
        histories={'A':list(zip(dates,range(1,len(dates)+1))),'B':list(zip(bdates,range(1,len(bdates)+1)))}
        rows=B.breadth_history([{'symbol':'A'},{'symbol':'B'}],histories,dates[-1],dates[-1])
        friday=next(r for r in rows if r['date']=='2026-10-23')
        self.assertEqual(friday['eligible']['200'],2);self.assertEqual(friday['lagged']['200'],1)
        self.assertEqual(rows[-1]['eligible']['200'],1);self.assertIsNone(rows[-1]['values']['200'])
        histories['B']=histories['B'][-19:]
        rows=B.breadth_history([{'symbol':'A'},{'symbol':'B'}],histories,dates[-1],dates[-1])
        friday=next(r for r in rows if r['date']=='2026-10-23')
        self.assertEqual(friday['eligible']['20'],1)

    def test_holdings_are_dated_and_equities_only_and_do_not_use_nav_weights_for_counts(self):
        csv='Fund Holdings as of,"Oct 22, 2026"\n\nTicker,Name,Asset Class,Market Value,Location,Exchange,Market Currency\nA,Alpha,Equity,100,United States,NASDAQ,USD\nUSD,Dollars,Cash,99,United States,-,USD\nB,Beta,Equity,1,United States,NASDAQ,USD\n'
        dated,rows=B.parse_holdings(csv,2);self.assertEqual(dated,'2026-10-22');self.assertEqual(len(rows),2)
        with self.assertRaises(ValueError):B.parse_holdings('<html>not csv</html>',1)
        with self.assertRaises(ValueError):B.parse_holdings(csv,500)

    def test_malaysia_codes_require_exact_local_equity_identity(self):
        good={'symbol':'1295.KL','exchange':'KLS','quoteType':'EQUITY','shortname':'PBBANK'}
        with patch.object(B,'fetch',return_value=json.dumps({'quotes':[good]})):
            self.assertEqual(B.resolve_malaysia_symbol({'ticker':'PBBANK'}),'1295.KL')
        for bad in [{**good,'exchange':'NYQ'},{**good,'shortname':'OTHER'},{**good,'quoteType':'ETF'}]:
            with patch.object(B,'fetch',return_value=json.dumps({'quotes':[bad]})):
                self.assertIsNone(B.resolve_malaysia_symbol({'ticker':'PBBANK'}))

    def test_adjusted_cache_bridge_rescales_older_closes_and_does_not_mix_split_bases(self):
        old=[(f'2026-10-{i:02d}',100.+i) for i in range(1,11)]
        recent=[(d,p/2) for d,p in old[4:]]+[('2026-10-11',56.)]
        result=B.merge_adjusted(old,recent)
        self.assertEqual(result[0],('2026-10-01',50.5));self.assertEqual(result[-1],('2026-10-11',56.))
        self.assertEqual(len(result),11)
        with self.assertRaises(ValueError):B.merge_adjusted(old,recent[-2:])

    def test_quote_identity_and_completed_date_are_checked(self):
        payload={'chart':{'result':[{'meta':{'symbol':'A','exchangeTimezoneName':'America/Toronto'},'timestamp':[datetime(2026,10,20,20,tzinfo=timezone.utc).timestamp(),datetime(2026,10,21,20,tzinfo=timezone.utc).timestamp()],'indicators':{'adjclose':[{'adjclose':[10.,11.]}]}}]}}
        points=B.parse_prices(payload,'A','2026-10-20',1);self.assertEqual(points,[('2026-10-20',10.)])
        with self.assertRaises(ValueError):B.parse_prices(payload,'B','2026-10-20',1)


    def test_coverage_diagnostics_match_sma_and_distinguish_each_absence(self):
        from datetime import date, timedelta
        dates=[(date(2025,12,1)+timedelta(days=i)).isoformat() for i in range(222)]
        cutoff=dates[-1]
        full=list(zip(dates,range(1,223)))
        holdings=[{'symbol':s,'country':c} for s,c in
            [('A','Taiwan'),('B','Taiwan'),('C','China'),('D','India'),
             ('E','India'),('F','Brazil'),(None,'Malaysia'),('G','China')]]
        hist={'A':full,'B':full[:-2],'C':full[:-4],
              'D':full[:-1]+[(cutoff,None)],'E':full[-51:]}
        first={'G':'2026-10-01'}
        diag=B.breadth_coverage_diagnostics(holdings,hist,cutoff,first)
        row=B.breadth_history(holdings,hist,cutoff,cutoff,first_trade_dates=first)[-1]
        self.assertEqual(diag['eligible'],row['eligible'])
        self.assertEqual(diag['universe'],row['universe'])
        self.assertEqual(diag['sma200_missing_by_country'],
            {'China':{'local_close_too_old':1},'India':{'latest_adjusted_close_null':1,'insufficient_consecutive_closes':1},
             'Brazil':{'no_quote_series':1},'Malaysia':{'unmapped_symbol':1}})
        self.assertEqual(diag['examples']['local_close_too_old'][0]['latest_local_date'],dates[-5])

    def test_historical_survivor_cohort_excludes_only_verified_future_first_quotes(self):
        from datetime import date,timedelta
        dates=[(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(230)]
        histories={'A':list(zip(dates,range(1,231))),'B':list(zip(dates[-20:],range(1,21)))}
        rows=B.breadth_history([{'symbol':'A'},{'symbol':'B'}],histories,dates[-1],dates[-1],first_trade_dates={'B':dates[-20]})
        before=next(p for p in rows if p['date']==dates[205])
        self.assertEqual(before['universe'],1);self.assertEqual(before['values']['200'],100.)
        self.assertEqual(rows[-1]['universe'],2);self.assertIsNone(rows[-1]['values']['200'])

    def test_wilder_rsi_uses_fourteen_changes_then_one_fourteenth_smoothing_and_preserves_gaps(self):
        from datetime import date,timedelta
        dates=[(date(2025,1,1)+timedelta(days=i)).isoformat() for i in range(40)]
        prices=[100.]
        for change in [1.]*7+[-1.]*7+[1.]:prices.append(prices[-1]+change)
        rows=B.rsi_history(list(zip(dates,prices)),dates[0])
        self.assertAlmostEqual(rows[14]['value'],50.)
        self.assertAlmostEqual(rows[15]['value'],53.5714)
        rows=B.rsi_history(list(zip(dates,[100.]*40)),dates[0]);self.assertEqual(rows[-1]['value'],50.)
        series=list(zip(dates,range(1,41)));series[-10]=(dates[-10],None)
        rows=B.rsi_history(series,dates[0]);self.assertIsNone(rows[-1]['value'])

    def test_green_source_flags_do_not_suppress_retry_of_a_missing_close(self):
        market={'status':'current','latest_date':'2026-10-29','rsi_status':'current','rsi_history':[{'date':'2026-10-30','value':52.}]}
        self.assertFalse(B.source_is_current(market,'2026-10-30'))
        market['latest_date']='2026-10-30'
        self.assertTrue(B.source_is_current(market,'2026-10-30'))
        market['rsi_history'][-1]['value']=None
        self.assertFalse(B.source_is_current(market,'2026-10-30'))

    def test_complete_daily_points_after_the_seed_survive_an_incomplete_latest_session(self):
        def point(day,value):return {'date':day,'kind':'reconstructed','values':{'20':value,'50':value,'100':value,'200':value}}
        prior=[point('2026-10-23',40.),point('2026-10-29',59.),point('2026-10-30',None)]
        before=copy.deepcopy(prior)
        calculated=[point('2026-10-23',45.),point('2026-10-29',61.),point('2026-10-30',None)]
        merged=B.merge_accepted_history(prior,calculated,'2026-10-24')
        self.assertEqual(prior,before)
        self.assertEqual(merged[0]['values']['200'],45.)
        self.assertEqual(merged[1]['values']['200'],59.)
        self.assertEqual(merged[1]['kind'],'dated_snapshot')
        repaired=B.merge_accepted_history(calculated,calculated,'2026-10-24',[before[1]])
        self.assertEqual(repaired[1]['values'],before[1]['values'])

    def test_same_requested_cutoff_retries_a_lagging_cache_and_keeps_one_adjustment_basis(self):
        import hashlib,threading
        from datetime import timedelta
        old=[((datetime(2026,10,10,tzinfo=timezone.utc)+timedelta(days=i)).date().isoformat(),100.+i) for i in range(20)]
        recent=old[10:]+[('2026-10-30',120.)]
        payload={'chart':{'result':[{'meta':{'symbol':'TEST','currency':'CAD','exchangeTimezoneName':'UTC'},'timestamp':[datetime.fromisoformat(d+'T20:00:00+00:00').timestamp() for d,v in recent],'indicators':{'adjclose':[{'adjclose':[v/2 for d,v in recent]}]}}]}}
        with tempfile.TemporaryDirectory() as folder:
            cache=Path(folder);path=cache/(hashlib.sha256(b'TEST').hexdigest()+'.json')
            path.write_text(json.dumps({'symbol':'TEST','cutoff':'2026-10-30','history_start_requested':'2010-01-01','history':old}))
            with patch.object(B,'fetch',return_value=json.dumps(payload)) as fetch:
                result=B.stock_prices('TEST','2026-10-30',cache,threading.Event())
                self.assertEqual(fetch.call_count,1)
            self.assertEqual(dict(result)['2026-10-10'],50.)
            self.assertEqual(dict(result)['2026-10-30'],60.)
            with patch.object(B,'fetch',side_effect=AssertionError('Completed cache must be reused')):
                self.assertEqual(dict(B.stock_prices('TEST','2026-10-30',cache,threading.Event())),dict(result))

if __name__=='__main__':unittest.main()

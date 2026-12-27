import copy
from datetime import date, datetime, timedelta
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import daily_fnb as F


class PermanentTracking(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.root = Path(self.temp.name)
        for name in [F.BASELINE, "data/fnb-model.json"]:
            p = self.root / name; p.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(ROOT / name, p)
        self.registry = F.register(self.root, {"schema_version": 1, "accounts": []})
        self.tickers = {t for a in self.registry["accounts"] for t in a["weights"]}

    def tearDown(self): self.temp.cleanup()

    def quotes(self, last="2026-10-19"):
        out = {t: {} for t in self.tickers}; day = date.fromisoformat(F.START)
        while day.isoformat() <= last:
            for t in out:
                out[t][day.isoformat()] = {"close": 100., "adjusted_close": 100., "distribution": 0., "split": 1., "symbol": t, "source_url": "https://example.test"}
            day = F.next_session(day)
        return out

    def run_day(self, day="2026-10-19", quotes=None):
        return F.run(self.root, datetime.fromisoformat(day + "T18:37:00").replace(tzinfo=F.TZ), quotes or self.quotes(day))

    def test_launch_16_accounts_at_exact_capital_and_original_weights(self):
        d = self.run_day(); self.assertEqual(len(d["accounts"]), 16)
        baseline = F.read(self.root / F.BASELINE)
        for a in d["accounts"]:
            self.assertAlmostEqual(a["history"][0]["value"], 10000.)
            self.assertEqual(a["launch_date"], F.START)
        for k in baseline["custom_order"]:
            self.assertEqual(next(a for a in d["accounts"] if a["id"] == "savy-" + k)["weights"], baseline["results"][k]["weights"])

    def test_idempotent_refresh_preserves_units_capital_and_daily_bytes(self):
        first = self.run_day(); file = self.root / "data/fnb-performance/days/2026-10-19.json"; accepted = file.read_bytes()
        second = self.run_day(); self.assertEqual(first, second); self.assertEqual(accepted, file.read_bytes())
        registry, days = F.load_state(self.root); F.validate(registry, days)

    def test_dividend_and_split_are_applied_once_then_reinvested(self):
        self.run_day(); q = self.quotes("2026-10-20")
        q["FEQT"]["2026-10-20"].update(close=50., adjusted_close=51., distribution=1., split=2.)
        q["FEQT"][F.START]["adjusted_close"] = 50.
        d = self.run_day("2026-10-20", q); a = next(a for a in d["accounts"] if a["id"] == "FEQT")
        self.assertAlmostEqual(a["history"][-1]["value"], 10200.)
        _, days = F.load_state(self.root); self.assertAlmostEqual(days[-1]["accounts"]["FEQT"]["units"]["FEQT"], 204.)
        self.run_day("2026-10-20", q); self.assertEqual(len(F.load_state(self.root)[1]), 2)

    def test_weights_drift_without_target_rebalancing(self):
        self.run_day(); q = self.quotes("2026-10-20"); q["FEQT"]["2026-10-20"].update(close=200., adjusted_close=200.)
        d = self.run_day("2026-10-20", q); a = next(a for a in d["accounts"] if a["id"] == "savy-1")
        self.assertAlmostEqual(a["history"][-1]["value"], 14000.)
        _, days = F.load_state(self.root); self.assertEqual(days[0]["accounts"]["savy-1"]["units"], days[1]["accounts"]["savy-1"]["units"])

    def test_missing_one_close_leaves_all_existing_files_intact(self):
        self.run_day(); old = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*.json")}
        q = self.quotes("2026-10-20"); del q["FEQT"]["2026-10-20"]
        with self.assertRaisesRegex(ValueError, "Missing official"): self.run_day("2026-10-20", q)
        self.assertEqual(old, {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob("*.json")})

    def test_missing_distribution_cross_check_blocks_partial_data(self):
        self.run_day(); q = self.quotes("2026-10-20"); q["FEQT"][F.START]["adjusted_close"] = 99.
        with self.assertRaisesRegex(ValueError, "does not reconcile"): self.run_day("2026-10-20", q)

    def test_vendor_revisions_never_rewrite_accepted_returns(self):
        self.run_day(); q = self.quotes("2026-10-20"); q["FEQT"][F.START].update(close=99., adjusted_close=99.)
        with self.assertRaisesRegex(ValueError, "Previously accepted"): self.run_day("2026-10-20", q)
        self.assertEqual(len(F.load_state(self.root)[1]), 1)

    def test_new_month_launches_separately_without_replaying_october(self):
        first = self.run_day(); archive = self.root / "data/fnb-performance/days/2026-10-19.json"; frozen = archive.read_bytes()
        d = F.read(self.root / F.BASELINE); d["optimization"].update(month="2026-11", generated_at="2026-11-01T07:37:00-05:00")
        d["results"]["proposal"]["name"] = "SAVY Actions · 2026-11"; d["results"]["proposal"]["weights"] = {"FEQT": 1.}
        F.write(self.root / "data/fnb-history/2026-11.json", d)
        result = self.run_day("2026-11-02"); new = next(a for a in result["accounts"] if a["id"] == "proposal-2026-11")
        self.assertEqual(new["launch_date"], "2026-11-02"); self.assertEqual(new["history"], [{"date": "2026-11-02", "value": 10000.}])
        self.assertEqual(archive.read_bytes(), frozen); self.assertEqual(len(result["accounts"]), 17)
        self.assertEqual(first["accounts"][0]["weights"], result["accounts"][0]["weights"])

    def test_publications_after_close_and_holidays_wait_next_session(self):
        self.assertEqual(F.publication_launch("2026-11-02T17:00:00-05:00"), date(2026, 11, 3))
        self.assertEqual(F.publication_launch("2026-12-24T13:01:00-05:00"), date(2026, 12, 29))
        self.assertEqual(F.publication_launch("2026-11-02T07:37:00-05:00"), date(2026, 11, 2))
        self.assertFalse(F.trading_day(date(2026, 8, 3)))
        self.assertTrue(F.trading_day(date(2026, 9, 30)))

    def test_first_close_attempt_is_1615_toronto_across_daylight_saving(self):
        for day, offset, previous in [("2026-10-20", "-04:00", date(2026, 10, 19)), ("2026-11-02", "-05:00", date(2026, 10, 30))]:
            self.assertEqual(F.completed_session(datetime.fromisoformat(day + "T16:14:59" + offset)), previous)
            self.assertEqual(F.completed_session(datetime.fromisoformat(day + "T16:15:00" + offset)), date.fromisoformat(day))
        self.assertEqual(F.completed_session(datetime.fromisoformat("2026-10-31T16:15:00-04:00")), date(2026, 10, 30))
        self.assertEqual(F.completed_session(datetime.fromisoformat("2026-10-12T16:15:00-04:00")), date(2026, 10, 9))

    def test_erased_registry_cannot_reset_investments(self):
        self.run_day(); (self.root / "data/fnb-performance/registry.json").unlink()
        with self.assertRaisesRegex(ValueError, "refusing to reset"): F.load_state(self.root)

    def test_changed_daily_record_or_definition_is_rejected(self):
        self.run_day(); registry, days = F.load_state(self.root)
        bad = copy.deepcopy(days); bad[0]["accounts"]["FEQT"]["value"] = 9999.
        with self.assertRaisesRegex(ValueError, "Changed daily"): F.validate(registry, bad)
        bad = copy.deepcopy(registry); bad["accounts"][0]["weights"]["FEQT"] += .01
        with self.assertRaisesRegex(ValueError, "Changed frozen"): F.validate(bad, days)

    def test_parser_undoes_future_splits_in_closes_and_distributions(self):
        stamp=lambda day:int(datetime.fromisoformat(day+"T13:30:00+00:00").timestamp())
        payload={"chart":{"result":[{"meta":{"symbol":"TEST.TO","currency":"CAD","instrumentType":"ETF","exchangeTimezoneName":"America/Toronto"},"timestamp":[stamp(d) for d in ["2026-10-19","2026-10-20","2026-10-21"]],"indicators":{"quote":[{"close":[50,49,49]}],"adjclose":[{"adjclose":[49.5,49,49]}]},"events":{"splits":{"x":{"date":stamp("2026-10-21"),"numerator":2,"denominator":1}},"dividends":{"x":{"date":stamp("2026-10-20"),"amount":.5}}}}]}}
        q=F.parse_prices(payload,"TEST.TO","2026-10-19","2026-10-21")
        self.assertEqual(q["2026-10-19"]["close"],100);self.assertEqual(q["2026-10-20"]["close"],98)
        self.assertEqual(q["2026-10-20"]["distribution"],1);self.assertEqual(q["2026-10-21"]["split"],2)
        payload["chart"]["result"][0]["meta"]["currency"]="USD"
        with self.assertRaisesRegex(ValueError,"identity"):F.parse_prices(payload,"TEST.TO",F.START,"2026-10-21")

    def test_dated_tmx_fallback_never_carries_an_old_quote_to_launch(self):
        class Client:
            def json(self, url, payload):
                return {"data": {"identity": {"symbol": "TEST", "currency": "CAD", "datatype": "etf"},
                    "raw": [{"datetime": "2026-10-16", "closePrice": 77.27}, {"datetime": "2026-10-19", "closePrice": 77.21}],
                    "adjusted": [{"datetime": "2026-10-16", "closePrice": 77.27}, {"datetime": "2026-10-19", "closePrice": 77.21}]}}
        fallback = F.tmx_closes(Client(), "TEST", "2026-10-16", "2026-10-19")
        ts = int(datetime.fromisoformat("2026-10-19T13:30:00+00:00").timestamp())
        payload = {"chart": {"result": [{"meta": {"symbol": "TEST.TO", "currency": "CAD", "instrumentType": "ETF", "exchangeTimezoneName": "America/Toronto"},
            "timestamp": [ts], "indicators": {"quote": [{"close": [None]}], "adjclose": [{"adjclose": [None]}]}}]}}
        q = F.parse_prices(payload, "TEST.TO", F.START, F.START, fallback)
        self.assertEqual(q[F.START]["close"], 77.21); self.assertEqual(q[F.START]["price_source"], "TMX Money")
        del fallback[F.START]
        self.assertEqual(F.parse_prices(payload, "TEST.TO", F.START, F.START, fallback), {})

    def test_tmx_fallback_uses_one_source_for_both_return_endpoints(self):
        stamp=lambda day:int(datetime.fromisoformat(day+"T13:30:00+00:00").timestamp())
        payload={"chart":{"result":[{"meta":{"symbol":"TEST.TO","currency":"CAD","instrumentType":"ETF","exchangeTimezoneName":"America/Toronto"},
            "timestamp":[stamp("2026-10-19"),stamp("2026-10-20")],"indicators":{"quote":[{"close":[77.27,None]}],"adjclose":[{"adjclose":[77.27,None]}]}}]}}
        class Client:
            def json(self,url): return payload
        official={day:{"close":price,"adjusted_close":price,"source_url":"https://money.tmx.com/en/quote/TEST"} for day,price in [("2026-10-19",77.21),("2026-10-20",77.08)]}
        cfg={"funds":{"TEST":{"quote_symbol":"TEST.TO"}}}
        with patch.object(F,"tmx_closes",return_value=official):
            q=F.collect(cfg,{"TEST"},"2026-10-19","2026-10-20",Client())["TEST"]
        self.assertEqual(q["2026-10-19"]["close"],77.21); self.assertEqual(q["2026-10-20"]["close"],77.08)
        self.assertEqual({p["price_source"] for p in q.values()},{"TMX Money"})
        # Even when Yahoo later populates both observations, keep the source of
        # the already accepted nominal anchor. No historical record is edited.
        payload["chart"]["result"][0]["indicators"]={"quote":[{"close":[77.27,77.10]}],"adjclose":[{"adjclose":[77.27,77.10]}]}
        with patch.object(F,"tmx_closes",return_value=official):
            q=F.collect(cfg,{"TEST"},"2026-10-19","2026-10-20",Client(),preferred_tmx={"TEST"})["TEST"]
        self.assertEqual(q["2026-10-19"]["close"],77.21); self.assertEqual(q["2026-10-20"]["close"],77.08)
        del official["2026-10-19"]
        with patch.object(F,"tmx_closes",return_value=official):
            with self.assertRaisesRegex(ValueError,"consistent TMX"): F.collect(cfg,{"TEST"},"2026-10-19","2026-10-20",Client(),preferred_tmx={"TEST"})

    def test_confirmed_cboe_revision_advances_without_rewriting_prior_session(self):
        self.run_day(); q=self.quotes("2026-10-20")
        symbol="FBAL.NE";stamp=lambda day:int(datetime.fromisoformat(day+"T13:30:00+00:00").timestamp())
        payload={"chart":{"result":[{"meta":{"symbol":symbol,"currency":"CAD","instrumentType":"ETF","exchangeTimezoneName":"America/Toronto"},
            "timestamp":[stamp(F.START),stamp("2026-10-20")],"indicators":{"quote":[{"close":[99.99,101.]}],"adjclose":[{"adjclose":[99.99,101.]}]}}]}}
        class Client:
            def json(self,url):return payload
        official={day:{"close":p,"adjusted_close":p,"source_url":"https://money.tmx.com/en/quote/FBAL%3AAQL"} for day,p in [(F.START,99.99),("2026-10-20",101.)]}
        cfg={"funds":{"FBAL":{"quote_symbol":symbol,"provider":"fidelity"}}}
        # A one-cent correction exceeds the accepted nominal tolerance at $15,
        # represented here by a 0.02 correction at the fixture's $100 price.
        for source in [payload["chart"]["result"][0]["indicators"]["quote"][0]["close"],payload["chart"]["result"][0]["indicators"]["adjclose"][0]["adjclose"]]:source[0]=99.98
        official[F.START].update(close=99.98,adjusted_close=99.98)
        with patch.object(F,"tmx_closes",return_value=official) as fallback:
            collected=F.collect(cfg,{"FBAL"},F.START,"2026-10-20",Client(),anchors={"FBAL":{"date":F.START,"close":100.}})["FBAL"]
        self.assertEqual(fallback.call_args.args[1],"FBAL:AQL")
        # Apply this verified observation to the existing FEQT fixture account.
        q["FEQT"]=collected
        archive=self.root / "data/fnb-performance/days/2026-10-19.json";frozen=archive.read_bytes()
        result=self.run_day("2026-10-20",q)
        self.assertEqual(archive.read_bytes(),frozen)
        self.assertAlmostEqual(next(a for a in result["accounts"] if a["id"]=="FEQT")["history"][-1]["value"],10100.)
        _,days=F.load_state(self.root);self.assertEqual(days[-1]["prices"]["FEQT"]["previous_close_revision"]["accepted_close"],100.)
        self.assertEqual(days[0]["accounts"]["FEQT"]["units"],days[1]["accounts"]["FEQT"]["units"])
        # A disagreeing second source cannot authorize the correction.
        official["2026-10-20"]["close"]=102.
        with patch.object(F,"tmx_closes",return_value=official):
            with self.assertRaisesRegex(ValueError,"Unconfirmed"):F.collect(cfg,{"FBAL"},F.START,"2026-10-20",Client(),anchors={"FBAL":{"date":F.START,"close":100.}})

    def test_cboe_previous_close_confirms_dated_issuer_window_and_keeps_archive(self):
        ticker, symbol, first, date = "FGRO", "FGRO.NE", F.START, "2026-10-20"
        initial = self.quotes()
        initial[ticker][first].update(close=19.11, adjusted_close=19.11, price_source="TMX Money")
        self.run_day(quotes=initial)
        archive = self.root / "data/fnb-performance/days/2026-10-19.json"
        frozen = archive.read_bytes()
        listing = {"axisCd": ticker, "currency": "CAD", "exchangeName": "Cboe CA",
                   "etfMarketPrice": {"priceAmt": "$19.38", "priceAmtDt": date}}
        cboe = {"symb_name": ticker, "primary_listing_exchange": "Cboe Canada", "state": "Closed",
                "ts": "2026-10-21 06:00:00", "prev_close": "19.3800", "last": "999"}
        history = [{"asAtDate": d, "mktPrice": v, "axisCode": ticker, "fundCode": ticker, "fundSeries": "L"}
                   for d, v in [("19-Oct-2026", 19.41), ("20-Oct-2026", 19.38)]]
        class Client:
            def json(self, url):
                if url == F.cboe_quote_url(symbol):
                    return {"data": cboe}
                if url == F.fidelity_history_url(ticker, first, date):
                    return {"fundHistory": history}
                if url == F.FID + "fund/EN/FGRO":
                    return {"axisCode": ticker, "etf": True, "series": {"L": listing}}
                raise AssertionError(url)
        daily = {d: {"close": v, "adjusted_close": v, "split": 1, "distribution": 0,
                     "price_source": "Yahoo Finance", "source_url": "https://finance.yahoo.com/quote/FGRO.NE/history/"}
                 for d, v in [(first, 19.41), (date, 19.34)]}
        anchor = {"date": first, "close": 19.11, "price_source": "TMX Money"}
        def get():
            return F.corroborated_cboe_fidelity_pair(Client(), ticker, symbol, first, date, [first, date], anchor, daily)
        # A provider can keep disagreeing with the already accepted close.
        # The original issuer price and dated Cboe evidence remain usable.
        previous_proof = {"source": "Cboe Canada", "source_url": F.cboe_quote_url(symbol),
                          "date": first, "observed_at": "2026-10-20T06:00:00-04:00",
                          "field": "prev_close", "state": "Closed", "symbol": ticker, "close": 19.41}
        previous_daily = dict(daily[first])
        daily[first].update(close=19.58, adjusted_close=19.58)
        with self.assertRaisesRegex(ValueError, "Older issuer and daily close disagree"):
            get()
        previous_anchor = dict(anchor)
        anchor.update(close=19.41, price_source=F.FIDELITY_MARKET_SOURCE, close_confirmation=previous_proof)
        pair = get()
        self.assertTrue(F.valid_fidelity_price(pair[date], date))
        pair[date]["close_confirmation"]["older_archived_cboe"]["close"] = 19.40
        self.assertFalse(F.valid_fidelity_price(pair[date], date))
        anchor.update(previous_anchor)
        anchor.pop("close_confirmation")
        daily[first] = previous_daily
        quotes = self.quotes(date); quotes[ticker] = get()
        self.run_day(date, quotes)
        self.assertEqual(archive.read_bytes(), frozen)
        _, days = F.load_state(self.root)
        recorded = days[-1]["prices"][ticker]
        self.assertEqual(recorded["close"], 19.38)
        self.assertEqual(recorded["previous_close_source_change"]["accepted_close"], 19.11)
        self.assertFalse(recorded["previous_close_source_change"]["historical_close_confirmed"])
        self.assertEqual({k: v["units"] for k, v in days[0]["accounts"].items()}, {k: v["units"] for k, v in days[1]["accounts"].items()})
        cboe["ts"] = "2026-10-20 18:30:00"
        with self.assertRaisesRegex(ValueError, "does not corroborate"):
            get()
        cboe["ts"] = "2026-10-21 06:00:00"; cboe["prev_close"] = "19.37"
        with self.assertRaisesRegex(ValueError, "does not corroborate"):
            get()
        cboe["prev_close"] = "19.38"; daily[date]["distribution"] = .01
        with self.assertRaisesRegex(ValueError, "corporate action"):
            get()

    def test_toronto_fidelity_market_close_confirms_only_new_observation(self):
        first, day, ticker, symbol = "2026-12-03", "2026-12-04", "FCUQ", "FCUQ.TO"
        stamp = lambda d: int(datetime.fromisoformat(d + "T14:30:00+00:00").timestamp())
        payload = {"chart": {"result": [{"meta": {"symbol": symbol, "currency": "CAD",
            "instrumentType": "ETF", "exchangeTimezoneName": "America/Toronto"},
            "timestamp": [stamp(first), stamp(day)], "indicators": {
                "quote": [{"close": [75.63, 74.72]}], "adjclose": [{"adjclose": [75.63, 74.72]}]}}]}}
        official = {d: {"close": v, "adjusted_close": v, "source_url": "https://money.tmx.com/en/quote/FCUQ"}
                    for d, v in [(first, 75.64), (day, 74.83)]}
        market = {"priceAmt": "$74.83", "priceAmtDt": day}
        listing = {"axisCd": ticker, "currency": "CAD", "exchangeName": "Toronto Stock Exchange",
                   "etfMarketPrice": market, "nav": 74.8381}
        class Client:
            def json(self, url):
                if url == F.FID + "fund/EN/FCUQ":
                    return {"axisCode": ticker, "etf": True, "series": {"L": listing}}
                return payload
        cfg = {"funds": {ticker: {"quote_symbol": symbol, "provider": "fidelity"}}}
        previous = {"date": first, "close": 75.63, "price_source": "TMX Money"}
        def collect():
            return F.collect(cfg, {ticker}, first, day, Client(),
                             preferred_tmx={ticker}, anchors={ticker: previous})[ticker]
        with patch.object(F, "tmx_closes", return_value=official):
            observed = collect()
            anchor, close = observed[first], observed[day]
            change = anchor["verified_source_change"]
            self.assertEqual(close["close"], 74.83)
            self.assertFalse(change["historical_close_confirmed"])
            self.assertEqual(previous["close"], 75.63)
            self.assertTrue(F.valid_source_change(change, anchor, previous, first, day, close))
            for exchange in ("Cboe CA", "Unknown"):
                listing["exchangeName"] = exchange
                with self.assertRaisesRegex(ValueError, "Unconfirmed"):
                    collect()
            listing["exchangeName"] = "Toronto Stock Exchange"
            market["priceAmtDt"] = first
            with self.assertRaisesRegex(ValueError, "Unconfirmed"):
                collect()
            market["priceAmtDt"] = day
            market["priceAmt"] = "$74.84"
            with self.assertRaisesRegex(ValueError, "Unconfirmed"):
                collect()

    def test_dated_fidelity_market_price_confirms_new_close_when_history_is_revised(self):
        day = "2026-10-20"
        ticker, symbol = "FGRO", "FGRO.NE"
        opening = self.quotes()
        opening[ticker][F.START].update(close=19.11, adjusted_close=19.11, price_source="TMX Money")
        self.run_day(quotes=opening)
        archive = self.root / "data/fnb-performance/days/2026-10-19.json"
        frozen = archive.read_bytes()
        timestamp = lambda date: int(datetime.fromisoformat(date + "T13:30:00+00:00").timestamp())
        payload = {"chart": {"result": [{
            "meta": {"symbol": symbol, "currency": "CAD", "instrumentType": "ETF", "exchangeTimezoneName": "America/Toronto"},
            "timestamp": [timestamp(F.START), timestamp(day)],
            "indicators": {"quote": [{"close": [19.41, 19.38]}], "adjclose": [{"adjclose": [19.41, 19.38]}]},
        }]}}
        tmx = {date: {"close": price, "adjusted_close": price, "source_url": "https://money.tmx.com/en/quote/FGRO%3ACC"}
               for date, price in [(F.START, 19.41), (day, 19.37)]}
        market = {"priceAmt": "$19.38", "priceAmtDt": day}
        fund = {"axisCode": ticker, "etf": True, "series": {"L": {
            "axisCd": ticker, "currency": "CAD", "exchangeName": "Cboe CA", "etfMarketPrice": market, "nav": 19.3676,
        }}}

        class Client:
            def json(self, url):
                return fund if url == F.FID + "fund/EN/FGRO" else payload

        config = {"funds": {ticker: {"quote_symbol": symbol, "provider": "fidelity"}}}
        anchors = {ticker: {"date": F.START, "close": 19.11, "price_source": "TMX Money"}}
        with patch.object(F, "tmx_closes", return_value=tmx):
            market["priceAmtDt"] = F.START
            with self.assertRaisesRegex(ValueError, "Unconfirmed"):
                F.collect(config, {ticker}, F.START, day, Client(), anchors=anchors)
            market["priceAmtDt"] = day
            verified = F.collect(config, {ticker}, F.START, day, Client(), anchors=anchors)[ticker]

        quotes = self.quotes(day)
        quotes[ticker] = verified
        self.run_day(day, quotes)
        self.assertEqual(archive.read_bytes(), frozen)
        _, days = F.load_state(self.root)
        new = days[-1]["prices"][ticker]
        self.assertEqual(new["close"], 19.38)
        self.assertEqual(new["price_source"], "Yahoo Finance")
        self.assertEqual(new["previous_close_revision"]["revised_close"], 19.41)
        self.assertEqual(new["previous_close_revision"]["evidence"][1]["next_close"], 19.37)
        self.assertEqual(new["previous_close_revision"]["next_close_confirmation"]["source"], F.FIDELITY_MARKET_SOURCE)
        tmx[F.START].update(close=19.40, adjusted_close=19.40)
        with patch.object(F, "tmx_closes", return_value=tmx):
            quotes[ticker] = F.collect(config, {ticker}, F.START, day, Client(), anchors=anchors)[ticker]
        revised = F.make_day(day, F.load_state(self.root)[0], quotes, days[0], days[-1]["recorded_at"])
        change = revised["prices"][ticker]["previous_close_source_change"]
        self.assertFalse(change["historical_close_confirmed"])
        self.assertEqual(change["next_close_confirmation"]["close"], 19.38)
        self.assertEqual(revised["accounts"], days[-1]["accounts"])
        self.assertEqual(archive.read_bytes(), frozen)

    def test_conflicting_fidelity_close_requires_two_dated_prices_and_preserves_ledger(self):
        ticker, symbol = "FGRO", "FGRO.NE"
        dates = [F.START, "2026-10-20", "2026-10-21"]
        first, last = dates[0], dates[-1]
        opening = self.quotes()
        opening[ticker][first].update(symbol=symbol, price_source="Yahoo Finance")
        self.run_day(quotes=opening)
        archive = self.root / f"data/fnb-performance/days/{first}.json"
        frozen = archive.read_bytes()
        ends = [datetime.combine(date.fromisoformat(s), F.regular_close(date.fromisoformat(s)), F.TZ)
                for s in dates]
        identity = {"symbol": symbol, "currency": "CAD", "instrumentType": "ETF",
                    "exchangeTimezoneName": "America/Toronto"}
        prices = [100., 97., 101.]
        daily_result = {"meta": identity, "timestamp": [int((end - timedelta(hours=6)).timestamp()) for end in ends],
                        "indicators": {"quote": [{"close": [98., 98., 102.]}], "adjclose": [{"adjclose": [98., 98., 102.]}]}}
        minute_result = {"meta": {**identity, "exchangeName": "NEO", "dataGranularity": "1m",
                                  "tradingPeriods": [[{"end": int(end.timestamp())}] for end in ends]},
                         "timestamp": [int((end - timedelta(minutes=1)).timestamp()) for end in ends],
                         "indicators": {"quote": [{"close": list(prices)}]}}
        rows = [{"asAtDate": date.fromisoformat(s).strftime("%d-%b-%Y"), "fundCode": ticker,
                 "axisCode": ticker, "fundSeries": "L", "mktPrice": p, "currentValue": p-.25}
                for s,p in zip(dates,prices,strict=True)]
        config = {"funds": {ticker: {"quote_symbol": symbol, "provider": "fidelity"}}}
        anchors = {ticker: {"date": first, "close": 100., "price_source": "Yahoo Finance"}}
        official = {s: {"close": p, "adjusted_close": p, "source_url": "https://money.tmx.com/en/quote/FGRO%3ACC"}
                    for s,p in zip(dates,[99.,96.,102.],strict=True)}

        class Client:
            def json(self, url):
                if url.startswith(F.FIDELITY_HISTORY):
                    return {"fundHistory": rows}
                if url.startswith(F.FID):
                    return {"axisCode": ticker, "etf": True, "series": {"L": {
                        "axisCd": ticker, "currency": "CAD", "exchangeName": "Cboe CA",
                        "etfMarketPrice": {"priceAmt": "$101", "priceAmtDt": last},
                    }}}
                return {"chart": {"result": [minute_result if "interval=1m" in url else daily_result]}}

        def collect():
            return F.collect(config, {ticker}, first, last, Client(), anchors=anchors)[ticker]

        with patch.object(F, "tmx_closes", return_value=official):
            minute_result["indicators"]["quote"][0]["close"][1] = 96.
            with self.assertRaisesRegex(ValueError, "final regular Yahoo bar disagree"):
                collect()
            minute_result["indicators"]["quote"][0]["close"][1] = prices[1]
            daily_result["events"] = {"dividends": {"x": {"date": daily_result["timestamp"][1], "amount": 1}}}
            with self.assertRaisesRegex(ValueError, "Corporate actions"):
                collect()
            del daily_result["events"]
            rows[0]["mktPrice"] = 99.
            with self.assertRaisesRegex(ValueError, "archived price disagreement"):
                collect()
            rows[0]["mktPrice"] = prices[0]
            confirmed = collect()

        quotes = self.quotes(last)
        quotes[ticker] = confirmed
        snap = self.run_day(last, quotes)
        self.assertEqual(snap["as_of"], last)
        self.assertEqual(archive.read_bytes(), frozen)
        _, ledger = F.load_state(self.root)
        self.assertEqual([d["prices"][ticker]["close"] for d in ledger], prices)
        self.assertEqual(ledger[-1]["prices"][ticker]["price_source"], F.FIDELITY_MARKET_SOURCE)
        self.assertEqual(ledger[-1]["prices"][ticker]["close_confirmation"]["close"], prices[-1])

    def test_confirmed_revision_with_late_yahoo_session_uses_one_official_history(self):
        self.run_day(); q=self.quotes("2026-10-20")
        symbol="FEQT.NE";stamp=int(datetime.fromisoformat(F.START+"T13:30:00+00:00").timestamp())
        payload={"chart":{"result":[{"meta":{"symbol":symbol,"currency":"CAD","instrumentType":"ETF","exchangeTimezoneName":"America/Toronto"},
            "timestamp":[stamp],"indicators":{"quote":[{"close":[99.98]}],"adjclose":[{"adjclose":[99.98]}]}}]}}
        class Client:
            def json(self,url):return payload
        official={day:{"close":price,"adjusted_close":price,"source_url":"https://money.tmx.com/en/quote/FEQT%3ACC"}
                  for day,price in [(F.START,99.98),("2026-10-20",101.)]}
        cfg={"funds":{"FEQT":{"quote_symbol":symbol}}}
        with patch.object(F,"tmx_closes",return_value=official):
            q["FEQT"]=F.collect(cfg,{"FEQT"},F.START,"2026-10-20",Client(),anchors={"FEQT":{"date":F.START,"close":100.}})["FEQT"]
        revision=q["FEQT"][F.START]["verified_revision"]
        self.assertFalse(revision["yahoo_next_close_available"])
        self.assertIsNone(revision["evidence"][0]["next_close"])
        archive=self.root / "data/fnb-performance/days/2026-10-19.json";frozen=archive.read_bytes()
        self.run_day("2026-10-20",q)
        _,days=F.load_state(self.root)
        self.assertEqual(archive.read_bytes(),frozen)
        self.assertEqual(days[0]["accounts"]["FEQT"]["units"],days[1]["accounts"]["FEQT"]["units"])
        self.assertAlmostEqual(days[1]["accounts"]["FEQT"]["value"],10100.)
        self.assertEqual(days[1]["prices"]["FEQT"]["previous_close_revision"]["revised_close"],99.98)
        # Missing a historical confirmation or the official next endpoint still blocks.
        official[F.START]["close"]=99.97
        with patch.object(F,"tmx_closes",return_value=official):
            with self.assertRaisesRegex(ValueError,"Unconfirmed"):F.collect(cfg,{"FEQT"},F.START,"2026-10-20",Client(),anchors={"FEQT":{"date":F.START,"close":100.}})
        official[F.START]["close"]=99.98;official.pop("2026-10-20")
        with patch.object(F,"tmx_closes",return_value=official):
            with self.assertRaisesRegex(ValueError,"consistent TMX"):F.collect(cfg,{"FEQT"},F.START,"2026-10-20",Client(),anchors={"FEQT":{"date":F.START,"close":100.}})

    def test_fallback_recovers_a_whole_missing_yahoo_session(self):
        symbol="TEST.TO";stamp=int(datetime.fromisoformat(F.START+"T13:30:00+00:00").timestamp())
        payload={"chart":{"result":[{"meta":{"symbol":symbol,"currency":"CAD","instrumentType":"ETF","exchangeTimezoneName":"America/Toronto"},
            "timestamp":[stamp],"indicators":{"quote":[{"close":[100.]}],"adjclose":[{"adjclose":[100.]}]}}]}}
        official={"2026-10-20":{"close":101.,"adjusted_close":101.,"source_url":"https://money.tmx.com/en/quote/TEST"}}
        parsed=F.parse_prices(payload,symbol,F.START,"2026-10-20",official)
        self.assertEqual(parsed["2026-10-20"]["close"],101.)

    def test_source_change_requires_two_new_closes_without_claiming_a_historical_correction(self):
        original = self.quotes(); original["FEQT"][F.START]["price_source"] = "Yahoo Finance"
        self.run_day(quotes=original)
        archive = self.root / "data/fnb-performance/days/2026-10-19.json"; frozen = archive.read_bytes()
        stamp = lambda day: int(datetime.fromisoformat(day + "T13:30:00+00:00").timestamp())
        payload = {"chart": {"result": [{"meta": {"symbol": "FEQT.NE", "currency": "CAD", "instrumentType": "ETF", "exchangeTimezoneName": "America/Toronto"},
            "timestamp": [stamp(F.START), stamp("2026-10-20")], "indicators": {"quote": [{"close": [99., 101.]}], "adjclose": [{"adjclose": [99., 101.]}]}}]}}
        class Client:
            def json(self, url): return payload
        official = {d: {"close": p, "adjusted_close": p, "source_url": "https://money.tmx.com/en/quote/FEQT%3ACC"} for d, p in [(F.START, 99.5), ("2026-10-20", 101.)]}
        cfg = {"funds": {"FEQT": {"quote_symbol": "FEQT.NE"}}}
        anchors = {"FEQT": {"date": F.START, "close": 100., "price_source": "Yahoo Finance"}}
        with patch.object(F, "tmx_closes", return_value=official):
            fresh = F.collect(cfg, {"FEQT"}, F.START, "2026-10-20", Client(), anchors=anchors)["FEQT"]
        change = fresh[F.START]["verified_source_change"]
        self.assertFalse(change["historical_close_confirmed"])
        self.assertNotIn("verified_revision", fresh[F.START])
        q = self.quotes("2026-10-20"); q["FEQT"] = fresh
        bad = copy.deepcopy(q); bad["FEQT"][F.START]["verified_source_change"]["next_date"] = "2026-10-21"
        with self.assertRaisesRegex(ValueError, "Previously accepted"): self.run_day("2026-10-20", bad)
        self.run_day("2026-10-20", q)
        _, days = F.load_state(self.root)
        self.assertEqual(archive.read_bytes(), frozen)
        self.assertEqual(days[0]["accounts"]["FEQT"]["units"], days[1]["accounts"]["FEQT"]["units"])
        self.assertAlmostEqual(days[1]["accounts"]["FEQT"]["value"], 10100.)
        self.assertNotIn("previous_close_revision", days[1]["prices"]["FEQT"])
        self.assertEqual(days[1]["prices"]["FEQT"]["previous_close_source_change"], change)
        # A later TMX response can also disagree with a prior TMX close.
        previous = copy.deepcopy(days[0]); previous["prices"]["FEQT"]["price_source"] = "TMX Money"
        anchors["FEQT"]["price_source"] = "TMX Money"
        with patch.object(F, "tmx_closes", return_value=official):
            q["FEQT"] = F.collect(cfg, {"FEQT"}, F.START, "2026-10-20", Client(),
                                  preferred_tmx={"FEQT"}, anchors=anchors)["FEQT"]
        resumed = F.make_day("2026-10-20", F.load_state(self.root)[0], q, previous, days[1]["recorded_at"])
        self.assertEqual(resumed["prices"]["FEQT"]["previous_close_source_change"]["accepted_source"], "TMX Money")
        self.assertEqual(resumed["accounts"], days[1]["accounts"])
        # An unconfirmed NEW close or an unknown accepted source still blocks.
        official["2026-10-20"].update(close=102., adjusted_close=102.)
        with patch.object(F, "tmx_closes", return_value=official):
            with self.assertRaisesRegex(ValueError, "Unconfirmed"): F.collect(cfg, {"FEQT"}, F.START, "2026-10-20", Client(), anchors=anchors)
        official["2026-10-20"].update(close=101., adjusted_close=101.)
        anchors["FEQT"].pop("price_source")
        with patch.object(F, "tmx_closes", return_value=official):
            with self.assertRaisesRegex(ValueError, "Unconfirmed"): F.collect(cfg, {"FEQT"}, F.START, "2026-10-20", Client(), anchors=anchors)


if __name__ == "__main__": unittest.main()


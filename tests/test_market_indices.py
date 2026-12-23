"""Synthetic fixtures: calendar dates, provider identity and outage preservation."""
import copy
import io
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from scripts import collect_market_indices as markets

NOW = datetime(2026, 10, 10, 18, tzinfo=timezone.utc)

def payload():
    return {"chart": {"error": None, "result": [{
        "meta": {"symbol": "EEM", "exchangeTimezoneName": "America/New_York"},
        "timestamp": [1791466200, 1791552600],
        "indicators": {"quote": [{"close": [60.0, 61.0]}]}}]}}

class MarketHistoryTests(unittest.TestCase):
    def test_missing_cboe_etf_session_uses_a_verified_official_anchor_without_rewriting_history(self):
        definition = {"id": "FEQT", "quote_symbol": "FEQT.NE", "currency": "CAD",
                      "source_url": "https://finance.yahoo.com/quote/FEQT.NE/"}
        history = [["2026-10-07", 60.0], ["2026-10-08", 61.0]]
        original = copy.deepcopy(history)
        official = {"2026-10-08": {"close": 61.0}, "2026-10-09": {"close": 62.0,
                    "source_url": "https://money.tmx.com/en/quote/FEQT%3ACC"}}
        with patch.object(markets.daily, "tmx_closes", return_value=official) as fetch:
            merged, source = markets.complete_etf_history(definition, history, NOW, "ETF")
        self.assertEqual(history, original)
        self.assertEqual(merged, original + [["2026-10-09", 62.0]])
        self.assertEqual(source["dates"], ["2026-10-09"])
        self.assertEqual((source["anchor_date"], source["anchor_close"]), ("2026-10-08", 61.0))
        self.assertEqual(fetch.call_args.args[1:], ("FEQT:CC", "2026-10-08", "2026-10-09"))
        response = payload()
        response["chart"]["result"][0]["meta"].update(symbol="FEQT.NE", currency="CAD", instrumentType="ETF")
        response["chart"]["result"][0]["timestamp"] = [int(datetime(2026, 10, day, 20, tzinfo=timezone.utc).timestamp()) for day in (7, 8)]
        registered = next(d for d in markets.definitions() if d["id"] == "FEQT")
        with patch.object(markets, "urlopen", return_value=io.StringIO(json.dumps(response))), patch.object(markets.daily, "tmx_closes", return_value=official):
            point = markets.fetch_index(registered, NOW)
        self.assertEqual((point["date"], point["value"]), ("2026-10-09", 62.0))
        self.assertEqual(point["source_url"], official["2026-10-09"]["source_url"])
        self.assertEqual(point["observation_source"]["anchor_date"], "2026-10-08")
        # Tuesday morning follows Thanksgiving in Toronto; Monday is not a session.
        holiday = datetime(2026, 10, 13, 10, tzinfo=timezone.utc)
        with patch.object(markets.daily, "tmx_closes") as fetch:
            self.assertEqual(markets.complete_etf_history(definition, merged, holiday, "ETF"), (merged, None))
            fetch.assert_not_called()
        for invalid in ({"2026-10-08": {"close": 61.0}},
                        {**official, "2026-10-08": {"close": 60.5}},
                        {**official, "2026-10-09": {"close": float("nan")}}):
            with patch.object(markets.daily, "tmx_closes", return_value=invalid), self.assertRaises(markets.macro.SourceError):
                markets.complete_etf_history(definition, history, NOW, "ETF")
        with patch.object(markets.daily, "tmx_closes") as fetch:
            self.assertEqual(markets.complete_etf_history({**definition, "quote_symbol": "MAXQ.NE"}, history, NOW, "EQUITY"), (history, None))
            self.assertEqual(markets.complete_etf_history({**definition, "currency": "USD"}, history, NOW, "ETF"), (history, None))
            fetch.assert_not_called()

    def test_fills_an_internal_cboe_gap_only_between_matching_official_anchors(self):
        definition = next(d for d in markets.definitions() if d["id"] == "FEQT")
        now = datetime(2026, 12, 22, 23, tzinfo=timezone.utc)
        history = [["2026-12-17", 18.41], ["2026-12-18", None], ["2026-12-22", 18.57]]
        official = {day: {"close": close, "source_url": "https://money.tmx.com/en/quote/FEQT%3ACC"}
                    for day, close in [("2026-12-17", 18.41), ("2026-12-18", 18.54),
                                       ("2026-12-21", 18.57), ("2026-12-22", 18.57)]}
        with patch.object(markets.daily, "tmx_closes", return_value=official) as fetch:
            merged, source = markets.complete_etf_history(definition, history, now)
            self.assertEqual(source["dates"], ["2026-12-18", "2026-12-21"])
            self.assertEqual(markets.macro.summarize(definition, merged, now)["change"], 0)
            self.assertEqual(history[1][1], None)
            fetch.return_value = {**official, "2026-12-22": {"close": 17}}
            with self.assertRaisesRegex(markets.macro.SourceError, "ancrages"):
                markets.complete_etf_history(definition, history, now)
            fetch.return_value = {**official, "2026-12-21": {"close": None}}
            with self.assertRaisesRegex(markets.macro.SourceError, "manquante"):
                markets.complete_etf_history(definition, history, now)

    def test_reviewed_anchor_unlocks_the_next_close_only_on_the_confirmed_basis(self):
        definition = next(d for d in markets.definitions() if d["id"] == "FEQT")
        history = [["2026-10-07", 60.0], ["2026-10-08", 61.3]]
        source_url = "https://money.tmx.com/en/quote/FEQT%3ACC"
        issuer_url = markets.daily.FID + "fund/EN/FEQT"
        official = {"2026-10-08": {"close": 61.0},
                    "2026-10-09": {"close": 62.0, "source_url": source_url}}
        review = {"quote_symbol": definition["quote_symbol"], "currency": "CAD",
                  "session": "2026-10-08", "provider_close": 61.3, "close": 61.0,
                  "source_urls": [source_url, issuer_url]}
        catalog = {"kind": "verified_market_closes", "schema_version": 1, "corrections": [review]}
        issuer_close = {"source_url": issuer_url, "date": "2026-10-09", "close": 62.0}
        with patch.object(markets.macro, "read_json", return_value=catalog), \
                patch.object(markets.daily, "tmx_closes", return_value=official) as fetch, \
                patch.object(markets.daily, "fidelity_market_close", return_value=issuer_close) as confirm:
            merged, source = markets.complete_etf_history(definition, history, NOW)
            point = markets.macro.summarize(definition, merged, NOW)
            markets.apply_verified_closes({"series": [point], "data_provider": "Yahoo Finance"})
            self.assertEqual(point["history"], [["2026-10-07", 60.0], ["2026-10-08", 61.0], ["2026-10-09", 62.0]])
            self.assertEqual((point["previous_value"], point["change"]), (61.0, 1.0))
            self.assertEqual((source["anchor_close"], source["anchor_provider_close"]), (61.0, 61.3))
            self.assertEqual(source["close_confirmation"], issuer_close)
            self.assertEqual(point["verified_closes"], [review])
            confirm.return_value = {**issuer_close, "close": 62.1}
            with self.assertRaisesRegex(markets.macro.SourceError, "TMX/Fidelity"):
                markets.complete_etf_history(definition, history, NOW)
            with self.assertRaisesRegex(markets.macro.SourceError, "ancrage"):
                markets.complete_etf_history(definition, history[:-1] + [["2026-10-08", 30.5]], NOW)
            fetch.return_value = {**official, "2026-10-08": {"close": 61.1}}
            with self.assertRaisesRegex(markets.macro.SourceError, "ancrage"):
                markets.complete_etf_history(definition, history, NOW)
            latest_repeats = history + [["2026-10-09", 61.3]]
            with self.assertRaisesRegex(markets.macro.SourceError, "répété"):
                markets.complete_etf_history(definition, latest_repeats, NOW)
            fetch.return_value = {"2026-10-09": {"close": 61.3}}
            self.assertEqual(markets.complete_etf_history(definition, latest_repeats, NOW), (latest_repeats, None))

    def test_confirmed_close_fixes_only_the_dated_canadian_listing(self):
        definition = next(d for d in markets.definitions() if d["id"] == "FEQT")
        history = [["2026-10-07", 60.0], ["2026-10-08", 61.0], ["2026-10-09", 63.0]]
        point = markets.macro.summarize(definition, history, NOW)
        unrelated = copy.deepcopy({**point, "quote_symbol": "FEQT.TO"})
        different_basis = {**point, "history": history[:-1] + [["2026-10-09", 31.5]]}
        review = {"quote_symbol": "FEQT.NE", "currency": "CAD", "session": "2026-10-09",
                  "provider_close": 63.0, "close": 62.0,
                  "source_urls": ["https://money.tmx.com/en/quote/FEQT%3ACC", "https://example.com/dated-close"]}
        payload = {"series": [point, unrelated, different_basis], "data_provider": "Yahoo Finance"}
        with patch.object(markets.macro, "read_json", return_value={
            "kind": "verified_market_closes", "schema_version": 1, "corrections": [review],
        }):
            markets.apply_verified_closes(payload)
        self.assertEqual((point["value"], point["previous_value"], point["change"]), (62.0, 61.0, 1.0))
        self.assertEqual(point["history"], history[:-1] + [["2026-10-09", 62.0]])
        self.assertEqual(point["source_url"], review["source_urls"][0])
        self.assertEqual(point["verified_closes"], [review])
        self.assertEqual(unrelated["history"], history)
        self.assertEqual(different_basis["history"][-1], ["2026-10-09", 31.5])

    def test_feqt_uses_the_canadian_etf_listing(self):
        definition = next(d for d in markets.definitions() if d["id"] == "FEQT")
        self.assertEqual(definition["quote_symbol"], "FEQT.NE")
        self.assertEqual(definition["currency"], "CAD")
        self.assertEqual(definition["unit"], "$ CA")
        self.assertEqual(definition["instrument_type"], "etf")

    def test_index_request_covers_the_ten_year_starting_close(self):
        definition = next(d for d in markets.definitions() if d["id"] == "EEM")
        with patch.object(markets, "urlopen", return_value=io.StringIO(json.dumps(payload()))) as request:
            markets.fetch_index(definition, NOW)
        query = parse_qs(urlparse(request.call_args.args[0].full_url).query)
        start = datetime.fromtimestamp(int(query["period1"][0]), timezone.utc)
        self.assertEqual(start, NOW.replace(year=2015))
        self.assertEqual(int(query["period2"][0]), int(NOW.timestamp()))
        self.assertEqual(query["interval"], ["1d"])
        self.assertNotIn("range", query)

    def test_security_request_retains_its_two_year_history(self):
        definition = next(d for d in markets.definitions() if d["id"] == "EEM")
        definition.pop("history_years")
        definition["history_range"] = "2y"
        with patch.object(markets, "urlopen", return_value=io.StringIO(json.dumps(payload()))) as request:
            markets.fetch_index(definition, NOW)
        query = parse_qs(urlparse(request.call_args.args[0].full_url).query)
        self.assertEqual(query, {"range": ["2y"], "interval": ["1d"]})

    def test_close_calendar_uses_the_exchange_timezone(self):
        data = payload()
        # 02:00 UTC belongs to the previous calendar date in New York.
        data["chart"]["result"][0]["timestamp"] = [1791424800, 1791511200]
        history = markets.parse_history(data, "EEM", NOW)
        self.assertEqual(history, [["2026-10-07", 60.0], ["2026-10-08", 61.0]])

    def test_wrong_symbol_rejected(self):
        with self.assertRaises(markets.macro.SourceError):
            markets.parse_history(payload(), "^GSPC", NOW)

    def test_wrong_currency_rejected(self):
        data = payload()
        data["chart"]["result"][0]["meta"]["currency"] = "USD"
        with self.assertRaises(markets.macro.SourceError):
            markets.parse_history(data, "EEM", NOW, "CAD")

    def test_weekend_live_fx_quote_is_not_a_daily_session(self):
        data = payload()
        result = data["chart"]["result"][0]
        result["meta"].update(symbol="CAD=X", exchangeTimezoneName="Europe/London", currency="CAD")
        result["timestamp"] = [int(datetime(2026, 10, day, tzinfo=timezone.utc).timestamp()) for day in (8, 9, 10)]
        result["indicators"]["quote"][0]["close"] = [1.42, 1.43, 1.99]
        self.assertEqual(markets.parse_history(data, "CAD=X", NOW, "CAD"), [["2026-10-08", 1.42], ["2026-10-09", 1.43]])

    def test_intraday_quote_is_not_published_as_a_close(self):
        data = payload()
        result = data["chart"]["result"][0]
        result["timestamp"].append(int(NOW.timestamp()))
        result["indicators"]["quote"][0]["close"].append(999.0)
        result["meta"]["currentTradingPeriod"] = {"regular": {"end": int(NOW.timestamp()) + 100}}
        self.assertEqual(len(markets.parse_history(data, "EEM", NOW)), 2)

    def test_next_session_metadata_does_not_hide_an_already_closed_session(self):
        data = payload()
        result = data["chart"]["result"][0]
        after_close = datetime(2026, 11, 3, 1, tzinfo=timezone.utc)  # Monday 20:00 EST.
        result["timestamp"].append(int(datetime(2026, 11, 2, 14, 30, tzinfo=timezone.utc).timestamp()))
        result["indicators"]["quote"][0]["close"].append(62.0)
        # Yahoo can already advertise Tuesday's regular period after Monday's close.
        result["meta"]["currentTradingPeriod"] = {"regular": {
            "start": int(datetime(2026, 11, 3, 14, 30, tzinfo=timezone.utc).timestamp()),
            "end": int(datetime(2026, 11, 3, 21, tzinfo=timezone.utc).timestamp())}}
        self.assertEqual(markets.parse_history(data, "EEM", after_close)[-1], ["2026-11-02", 62.0])
        self.assertEqual(markets.parse_history(data, "EEM", after_close.replace(hour=10))[-1], ["2026-11-02", 62.0])

    def test_fx_period_ending_at_midnight_keeps_its_live_bar_out(self):
        data = payload()
        result = data["chart"]["result"][0]
        result["meta"].update(symbol="CAD=X", currency="CAD", exchangeTimezoneName="Europe/London")
        result["timestamp"].append(int(datetime(2026, 11, 3, tzinfo=timezone.utc).timestamp()))
        result["indicators"]["quote"][0]["close"].append(1.40)
        result["meta"]["currentTradingPeriod"] = {"regular": {
            "end": int(datetime(2026, 11, 4, tzinfo=timezone.utc).timestamp())}}
        intraday = datetime(2026, 11, 3, 10, tzinfo=timezone.utc)
        self.assertNotIn("2026-11-03", dict(markets.parse_history(data, "CAD=X", intraday, "CAD")))

    def test_invalid_values_and_future_dates_are_discarded(self):
        data = payload()
        result = data["chart"]["result"][0]
        result["timestamp"] += [int(NOW.timestamp()) - 86400 * 4, int(NOW.timestamp()) - 86400 * 3, int(NOW.timestamp()) + 86400]
        result["indicators"]["quote"][0]["close"] += [True, float("nan"), 999.0]
        self.assertEqual(len(markets.parse_history(data, "EEM", NOW)), 2)

    def test_missing_observations_remain_gaps(self):
        data = payload()
        result = data["chart"]["result"][0]
        result["timestamp"].insert(0, result["timestamp"][0] - 86400)
        result["indicators"]["quote"][0]["close"].insert(0, None)
        self.assertIsNone(markets.parse_history(data, "EEM", NOW)[0][1])

    def test_mismatched_dates_and_values_rejected(self):
        data = payload()
        data["chart"]["result"][0]["timestamp"].append(int(NOW.timestamp()))
        with self.assertRaises(markets.macro.SourceError):
            markets.parse_history(data, "EEM", NOW)

    def test_an_outage_preserves_previous_observations_per_market(self):
        definitions = markets.definitions()
        points = [markets.macro.summarize(d, [["2026-10-08", 60.0], ["2026-10-09", 61.0]], NOW) for d in definitions]
        previous = {"series": points, "last_successful_update": NOW.isoformat()}
        def fetch(definition, now):
            if definition["id"] == "EEM":
                raise markets.macro.SourceError("Synthetic outage")
            return copy.deepcopy(next(p for p in points if p["id"] == definition["id"]))
        result = markets.macro.collect_sources(definitions, previous, NOW, fetcher=fetch)
        self.assertEqual(result["coverage"], {"total": 6, "fresh": 5, "cached": 1, "unavailable": 0})
        cached = next(p for p in result["series"] if p["id"] == "EEM")
        self.assertEqual((cached["value"], cached["date"], cached["fetch_status"]), (61.0, "2026-10-09", "cached"))
        self.assertEqual(cached["source_url"], next(d for d in definitions if d["id"] == "EEM")["source_url"])
        self.assertEqual(cached["source_label"], "Yahoo Finance")

    def test_total_failure_without_cache_does_not_replace_the_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "market-indices.json"
            path.write_text('{"existing":true}')
            with patch.object(markets, "fetch_index", side_effect=markets.macro.SourceError("Synthetic outage")):
                self.assertEqual(markets.main(["--output-dir", temporary]), 1)
            self.assertEqual(json.loads(path.read_text()), {"existing": True})

if __name__ == "__main__":
    unittest.main()

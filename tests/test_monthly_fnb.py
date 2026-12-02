import copy
from datetime import date
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import fnb_sources as sources
from scripts import monthly_fnb as model

ROOT = Path(__file__).resolve().parents[1]


class ReturnGuards(unittest.TestCase):
    def test_latest_risk_free_observation_is_selected_even_in_reverse_order(self):
        class Client:
            def json(self, url):
                return {"observations": [{"d":"2026-10-16","TB.CDN.90D.MID":{"v":"2.37"}}, {"d":"2026-10-15","TB.CDN.90D.MID":{"v":"2.38"}}]}
        r = sources.risk_free(Client(), "2026-09")
        self.assertEqual(r["date"], "2026-10-16")
        self.assertAlmostEqual(r["rate"], .0237)

    def test_fidelity_foreign_and_canadian_equity_labels_are_counted(self):
        alloc = lambda values: {"CM":{"asOfDate":"2026-09-30", "allocations": {k:{"value":str(v)} for k,v in values.items()}}}
        d = {"axisCode":"FCUL", "series":{"L":{"currency":"CAD", "merPct":"0.38%"}}, "allocations":{
            "assetAllocations":alloc({"Foreign Equities":95, "Canadian Equities":4.9, "Other Investments":.1}),
            "countryAllocations":alloc({"United States":95, "Canada":4.9}),
            "sectorAllocations":alloc({"Information Technology":99.9})},
            "holdings":{"holdingsByCategory":{"":{"asOfDate":"2026-09-30", "holdings":[{"name":"Apple", "netPercent":"99.9%", "marketValue":"$999"}]}}}}
        class Client:
            def json(self, url):
                return {"asOfDate":"2026-09-30", "dailyPerformanceBySeries":{"L":[1.001]*100}} if "dailyPerformance" in url else d
        r = sources.fidelity(Client(), "FCUL", {"mer":.0038,"source_url":"https://www.fidelity.ca/","provider":"fidelity"}, "2026-09")
        self.assertAlmostEqual(r["assets"]["equity"], .999)
        self.assertAlmostEqual(r["assets"]["cash"], .001)
        self.assertAlmostEqual(r["mer"], .0038)

    def test_fidelity_digital_assets_requires_a_verified_nonzero_bitcoin_position(self):
        old = {"name": "Cryptocurrencies", "pct": "2.5"}
        new = {"name": "Digital Assets", "pct": "2.5",
               "funds": [{"fundNm": "Fidelity Advantage Bitcoin ETF®", "pct": "2.5"}]}
        self.assertEqual(sources.fidelity_wrapper_crypto([old]), .025)
        self.assertEqual(sources.fidelity_wrapper_crypto([new]), .025)
        for rows in ([], [old, new], [{**new, "funds": []}],
                     [{**new, "pct": "2.0"}], [{**old, "pct": "0"}]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                sources.fidelity_wrapper_crypto(rows)

    def test_fciv_uses_dated_disclosed_equities_without_relabeling_signed_assets(self):
        def alloc(values):
            return {"CM": {"asOfDate": "2026-10-31",
                           "allocations": {k: {"value": str(v)} for k, v in values.items()}}}
        d = {"axisCode": "FCIV", "series": {"L": {"currency": "CAD", "merPct": "0.5%"}},
             "allocations": {"assetAllocations": alloc({"Foreign Equities": 100.4, "Other Investments": -.4}),
                             "countryAllocations": alloc({"Japan": 100}),
                             "sectorAllocations": alloc({"Financials": 100})},
             "holdings": {"holdingsByCategory": {"": {"asOfDate": "2026-12-01", "holdings": [
                 {"name": "Equity", "netPercent": "99.19%", "marketValue": "$999"},
                 {"name": "MSCI EAFE FUT DEC26 MFSZ6", "netPercent": "-0.03%", "marketValue": "-$3"},
             ]}}}}
        class Client:
            def json(self, url):
                return {"asOfDate": "2026-11-30", "dailyPerformanceBySeries": {"L": [1.0] * 100}} if "dailyPerformance" in url else d
        fund = model.read(ROOT / "data/fnb-model.json")["funds"]["FCIV"]
        obtained = sources.fidelity(Client(), "FCIV", fund, "2026-11")
        self.assertAlmostEqual(obtained["assets"]["equity"], .9919)
        self.assertEqual(obtained["dates"]["assets"], "2026-12-01")
        self.assertEqual(obtained["dates"]["geography"], "2026-10-31")
        self.assertEqual(obtained["exposure_status"]["status"], "official_holdings_based")
        d["holdings"]["holdingsByCategory"][""]["holdings"][0]["netPercent"] = "102%"
        with self.assertRaisesRegex(ValueError, "disclosed long equity holdings"):
            sources.fidelity(Client(), "FCIV", fund, "2026-11")

    def test_total_return_levels_retain_distributions_and_splits_without_raw_price_spikes(self):
        points = [("2024-09-30", 100.), ("2024-10-15", 102.), ("2024-10-31", 103.09), ("2024-11-29", 105.)]
        r = sources.monthly_from_levels(points, "2024-11")
        self.assertAlmostEqual(r["2024-10"], .0309)
        self.assertAlmostEqual(r["2024-11"], 105 / 103.09 - 1)

    def test_negative_fidelity_exposure_retains_one_coherent_official_snapshot(self):
        def row(day, values):
            return {"asOfDate": day, "allocations": {k: {"value": str(v)} for k, v in values.items()}}
        alloc = {
            "assetAllocations": {"CM": row("2026-09-30", {"Foreign Equities": 101, "Other Investments": -1}),
                "LM": row("2026-08-31", {"Foreign Equities": 99.9, "Other Investments": .1})},
            "countryAllocations": {"CM": row("2026-09-30", {"United States": 101}), "LM": row("2026-08-31", {"Canada": 99.9})},
            "sectorAllocations": {"CM": row("2026-09-30", {"Financials": 101}), "LM": row("2026-08-31", {"Industrials": 99.9})}}
        original = copy.deepcopy(alloc)
        selected, warning = sources.fidelity_allocation_snapshot(alloc)
        self.assertEqual(alloc, original)
        self.assertEqual(warning["used_date"], "2026-08-31")
        self.assertEqual(warning["latest_date"], "2026-09-30")
        self.assertTrue(all(selected[k]["CM"] == alloc[k]["LM"] for k in alloc))
        alloc["sectorAllocations"]["LM"]["asOfDate"] = "2026-07-31"
        with self.assertRaisesRegex(ValueError, "no coherent"):
            sources.fidelity_allocation_snapshot(alloc)

    def test_partial_and_missing_months_cannot_be_fabricated(self):
        r = sources.monthly_from_levels([("2026-07-31", 100.), ("2026-08-31", 102.), ("2026-09-15", 103.)], "2026-09")
        self.assertEqual(set(r), {"2026-08"})
        r = sources.monthly_from_levels([("2026-06-30", 100.), ("2026-08-31", 102.)], "2026-08")
        self.assertEqual(r, {})

    def test_rbc_current_public_service_preserves_total_return_and_checks_identity(self):
        d = {"currency": "CAD", "ticker": "RUD", "exchange": "TSX", "equityRatio": 100,
            "fixedIncomeRatio": 0, "mer": .0043,
            "performance": {"growth10k": {"2026-08-31": {"val": 100}, "2026-09-30": {"val": 103}}},
            "portfolio": {"geographic": [{"en": "United States", "val": 100}],
                "sector": {"Information Technology": 100}, "holdings": {"allHoldings": {"Apple": 100}}},
            "analysisDate": {k: "2026-09-30" for k in ["performance", "holdings", "geographic", "portfolio", "assetMix"]}}
        calls = []
        class Client:
            def get(self, url): return "<app-root></app-root>"
            def json(self, url, payload):
                calls.append((url, payload))
                return {"entity": {"jsonObjectView": {"contentlets": [{"jsonFDSFundData": d}]}}}
        fund = {"mer": .0043, "source_url": "https://www.rbcgam.com/en/ca/products/etfs/RUD/detail", "provider": "rbc"}
        r = sources.rbc(Client(), "RUD", fund, "2026-09")
        self.assertAlmostEqual(r["returns"]["2026-09"], .03)
        self.assertEqual(calls[0][0], r["holdings"]["data_url"])
        self.assertIn("+FDSETFDetailsData.ticker:RUD", calls[0][1]["query"])
        d["currency"] = "USD"
        with self.assertRaisesRegex(ValueError, "RBC identity"):
            sources.rbc(Client(), "RUD", fund, "2026-09")

    def test_rud_normalizes_only_reconciled_long_holdings_and_keeps_raw_mix(self):
        day = "2026-10-31"
        d = {"currency": "CAD", "ticker": "RUD", "exchange": "TSX",
             "equityRatio": 102.9588, "fixedIncomeRatio": -2.9588, "mer": .0043,
             "performance": {"growth10k": {"2026-07-31": {"val": 100}, "2026-08-31": {"val": 101}}},
             "portfolio": {"geographic": [{"en": "United States", "val": 100}],
                           "sector": {"Information Technology": 100},
                           "holdings": {"allHoldings": {"Apple": 60.000002, "Microsoft": 40}}},
             "analysisDate": {k: day for k in ["performance", "holdings", "geographic", "portfolio", "assetMix"]}}
        d["analysisDate"]["holdings"] = "2026-12-01"
        class Client:
            def get(self, url): return "const fundData = " + json.dumps(d) + ";\n"
        fund = {"mer": .0043, "source_url": "https://www.rbcgam.com/en/ca/products/etfs/RUD/detail", "provider": "rbc"}
        r = sources.rbc(Client(), "RUD", fund, "2026-08")
        self.assertEqual(r["assets"]["equity"], 1.)
        self.assertEqual(r["assets"]["bond"], 0.)
        self.assertAlmostEqual(sum(w for _, w in r["holdings"]["positions"]), 1.)
        self.assertAlmostEqual(dict(r["holdings"]["positions"])["Apple"], .60)
        self.assertEqual(r["holdings"]["weight_basis"], "normalized_long_equity_sleeve")
        self.assertEqual(r["exposure_status"]["official_equity_pct"], 102.9588)
        self.assertEqual(r["exposure_status"]["official_fixed_income_pct"], -2.9588)
        self.assertEqual(r["exposure_status"]["latest_date"], day)
        self.assertEqual(r["dates"]["assets"], "2026-12-01")
        d["portfolio"]["holdings"]["allHoldings"]["Microsoft"] = 10
        with self.assertRaisesRegex(ValueError, "do not reconcile"):
            sources.rbc(Client(), "RUD", fund, "2026-08")

    def test_completed_month_uses_the_actual_last_canadian_trading_day(self):
        self.assertEqual(sources.last_trading_day("2024-03"), date(2024,3,28))
        self.assertEqual(sources.last_trading_day("2026-10"), date(2026,10,30))
        self.assertEqual(sources.last_trading_day("2026-05"), date(2026,5,29))
        self.assertEqual(sources.monthly_from_levels([("2026-08-31",100.), ("2026-09-29",101.)],"2026-09"), {})

    def test_annual_rebalance_is_checked_against_independent_position_levels(self):
        dates = ["2025-11", "2025-12", "2026-01", "2026-02"]
        funds = {"A": [.10, .10, -.10, .20], "B": [-.05, 0., .05, 0.]}
        r = model.portfolio_returns({"A": .6, "B": .4}, funds, dates)
        self.assertAlmostEqual(r[0], .6 * .10 + .4 * -.05)
        self.assertAlmostEqual(r[1], (.6 * 1.1**2 + .4 * .95) / (.6 * 1.1 + .4 * .95) - 1)
        self.assertAlmostEqual(r[2], .6 * -.10 + .4 * .05)
        self.assertAlmostEqual(r[3], (.6 * .9 * 1.2 + .4 * 1.05) / (.6 * .9 + .4 * 1.05) - 1)


class PublicationGuards(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baseline = model.read(ROOT / "data/fnb-history/baseline-2026-10-19.json")
        cls.current = model.read(ROOT / "data/fnb-analysis.json") if (ROOT / "data/fnb-analysis.json").exists() else None
        cls.initial = model.read(ROOT / "data/fnb-history/2026-10.json") if (ROOT / "data/fnb-history/2026-10.json").exists() else None

    def test_entire_initial_history_and_allocations_are_preserved(self):
        if not self.current: self.skipTest("Initial research not yet generated")
        model.validate(self.current, self.baseline)
        for key in self.baseline["order"]:
            self.assertEqual(self.current["results"][key]["weights"], self.baseline["results"][key]["weights"])
            self.assertEqual(self.current["results"][key]["monthly"][:40], self.baseline["results"][key]["monthly"])

    def test_archive_idempotency_never_calls_sources_or_overwrites_results(self):
        if not self.current: self.skipTest("Initial research not yet generated")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root / "data/fnb-history").mkdir(parents=True)
            config = model.read(ROOT / "data/fnb-model.json")
            model.write(root / "data/fnb-model.json", config)
            model.write(root / config["baseline"], self.baseline)
            model.write(root / "data/fnb-history/2026-10.json", self.initial)
            file = root / "data/fnb-history/2026-10.json"; before = file.read_bytes()
            with patch.object(model, "collect", side_effect=AssertionError("Must not fetch a duplicate month")):
                model.main(["--root", str(root), "--date", "2026-10-31"])
            self.assertEqual(before, file.read_bytes())

    def test_new_month_proposal_can_change_while_existing_histories_only_extend(self):
        if not self.current: self.skipTest("Initial research not yet generated")
        config = model.read(ROOT / "data/fnb-model.json"); current = self.initial; u = current["universe"]
        data = {"as_of":"2026-10-31", "risk_free":current["optimization"]["risk_free"], "funds":{}}
        extra = model.read(ROOT / "data/fnb-frontier-universe.json")["funds"] if (ROOT / "data/fnb-frontier-universe.json").exists() else {}
        for t in config["funds"]:
            if t not in u["returns"] and t != "VEQT":
                f = extra.get(t) or {"returns":self.current["universe"]["returns"][t], "geo":self.current["universe"]["geo"][t], "sector":self.current["universe"]["sector"][t], "equity":self.current["universe"]["equity"][t], "mer":self.current["universe"]["mer"][t], "source_dates":self.current["source_dates"][t], "source_url":self.current["source_urls"][t], "method":self.current["data_methods"][t]}
                data["funds"][t] = {"returns":{**dict(zip(current["dates"], f["returns"])), "2026-10":.01},
                    "geo":f["geo"], "sector":f["sector"], "assets":{"equity":f["equity"], "cash":1-f["equity"], "bond":0., "crypto":0., "gold":0.},
                    "mer":f["mer"], "dates":f["source_dates"], "source_url":f["source_url"], "return_method":f["method"]}
                continue
            data["funds"][t] = {"returns":{"2026-10":.01}, "geo":u["geo"][t], "sector":u["sector"][t],
                "assets":{a:u[a][t] for a in ["equity","bond","crypto","gold","cash"]}, "mer":u["mer"][t],
                "dates":current["source_dates"][t], "source_url":current["source_urls"][t], "return_method":"Test fixture"}
        weights = dict(current["results"]["proposal"]["weights"])
        weights["FCUL"] -= .001; weights["FCUQ"] += .001
        original = copy.deepcopy(current)
        with patch.object(model,"optimize",return_value=weights), patch.object(model,"walk_forward",return_value=current["optimization"]["validation"]):
            new = model.refresh_analysis(current,self.baseline,data,config,"2026-11-01T12:37:00Z")
        model.validate(new,self.baseline)
        self.assertEqual(current,original)
        self.assertEqual(new["results"]["proposal"]["weights"],weights)
        for t in extra:
            self.assertEqual(new["universe"]["returns"][t][:40],extra[t]["returns"][:40])
        self.assertNotIn("VEQT",new["optimization"]["eligible_funds"])
        self.assertNotIn("XEQT",new["optimization"]["eligible_funds"])
        self.assertNotEqual(new["results"]["proposal"]["monthly"][:40],current["results"]["proposal"]["monthly"])
        for k in self.baseline["order"]:
            self.assertEqual(new["results"][k]["monthly"][:40],current["results"][k]["monthly"])
            self.assertEqual(len(new["results"][k]["monthly"]),41)

    def test_failed_collection_changes_only_status_and_keeps_no_new_recommendation(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root / "data/fnb-history").mkdir(parents=True)
            config = model.read(ROOT / "data/fnb-model.json")
            model.write(root / "data/fnb-model.json", config)
            model.write(root / config["baseline"], self.baseline)
            model.write(root / "data/fnb-analysis.json", self.current or self.baseline)
            before = (root / "data/fnb-analysis.json").read_bytes()
            with patch.object(model, "collect", side_effect=ValueError("Issuer is late")):
                with self.assertRaisesRegex(ValueError, "Issuer is late"):
                    model.main(["--root", str(root), "--date", "2026-11-01"])
            self.assertEqual(before, (root / "data/fnb-analysis.json").read_bytes())
            self.assertFalse((root / "data/fnb-history/2026-11.json").exists())
            self.assertEqual(model.read(root / "data/fnb-status.json")["status"], "retrying")

    def test_funds_with_crypto_bonds_gold_or_material_cash_are_excluded(self):
        config = {"funds": {t: {"currency": "CAD", "exchange": "TSX", "equity_eligible": True} for t in ["equity", "crypto", "bond", "gold", "cash"]}}
        data = {"funds": {}}
        for ticker in config["funds"]:
            assets = dict(equity=1., crypto=0., bond=0., gold=0., cash=0.)
            if ticker != "equity": assets.update(equity=.90, **{ticker: .1})
            data["funds"][ticker] = {"assets": assets}
        self.assertEqual(model.eligible_funds(config, data), ["equity"])

    def test_chronological_training_never_reads_the_next_return(self):
        dates = model.months_between("2024-01", "2026-04")
        returns = {"A": [i / 1000 for i in range(len(dates))], "FEQT": [i / 2000 for i in range(len(dates))]}
        config = {"optimization": {"minimum_training_months": 24, "trading_cost_one_way": .0005,
            "objective": "joint_sharpe_information", "information_benchmark": "FEQT"}}
        calls = []
        def fit(train, names, src, conf, benchmark, rf):
            calls.append(len(train["A"]))
            self.assertEqual(len(benchmark), len(train["A"]))
            self.assertEqual(train["FEQT"], returns["FEQT"][:len(train["A"])])
            self.assertLess(train["A"][-1], returns["A"][len(train["A"])])
            return {"A": 1.}
        with patch.object(model, "optimize", side_effect=fit):
            v = model.walk_forward(returns, ["A"], {}, config, returns["A"], .02, dates)
        self.assertEqual(calls, [24,25,26,27])
        self.assertAlmostEqual(v["monthly"][0], (1 + .024) * .9995 - 1)
        self.assertTrue(all(r["training_end"] < r["month"] for r in v["audit"]))
        self.assertIn("FEQT", v["comparisons"])

    def test_feqt_crypto_is_allowed_as_part_of_the_total_portfolio_budget(self):
        config = model.read(ROOT / "data/fnb-model.json")
        self.assertTrue(config["funds"]["FEQT"]["equity_eligible"])
        self.assertEqual(config["funds"]["FEQT"]["max_weight"], .50)
        self.assertEqual(config["funds"]["CGL.C"]["max_weight"], .05)
        self.assertEqual(config["funds"]["XIT"]["max_weight"], .10)
        self.assertEqual(config["funds"]["ZEB"]["max_weight"], .10)
        self.assertEqual(config["optimization"]["geo_tolerance"], .10)
        self.assertEqual(config["optimization"]["sector_tolerance"], .07)
        self.assertEqual(config["optimization"]["crypto_cap"], .03)
        cfg = {"funds":{"FEQT":config["funds"]["FEQT"]},"optimization":{"crypto_cap":.03}}
        assets = {"equity":.968,"crypto":.032,"bond":0.,"gold":0.,"cash":0.}
        self.assertEqual(model.eligible_funds(cfg,{"funds":{"FEQT":{"assets":assets}}}),["FEQT"])
        cfg["optimization"]["crypto_cap"] = 0
        self.assertEqual(model.eligible_funds(cfg,{"funds":{"FEQT":{"assets":assets}}}),[])

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "Numerical research dependencies not installed")
    def test_optimizer_crypto_cap_survives_pruning_and_rounding(self):
        import math
        config = model.read(ROOT / "data/fnb-model.json")
        names = ["A","B","C","D","E","F"]
        config["funds"] = {t:{"max_weight":.35} for t in names}
        geo,sector = self.current["universe"]["ref_geo"],self.current["universe"]["ref_sector"]
        data = {"funds":{"VEQT":{"geo":geo,"sector":sector}}}
        returns = {}
        for i,t in enumerate(names):
            crypto = .08 if i<3 else 0.
            data["funds"][t] = {"assets":{"equity":1-crypto,"crypto":crypto},"geo":geo,"sector":sector,"mer":.001}
            returns[t] = [(.025 if i<3 else .004)+.008*math.sin(m*.8+i*.1) for m in range(36)]
        benchmark = [.01+.008*math.sin(m*.8) for m in range(36)]
        returns["FEQT"] = benchmark
        weights = model.optimize(returns,names,data,config,benchmark,.02)
        exposure = sum(w*data["funds"][t]["assets"]["crypto"] for t,w in weights.items())
        self.assertLessEqual(exposure,.03+1e-8)
        self.assertGreater(exposure,.025)
        self.assertAlmostEqual(sum(weights.values()),1.)

    def test_published_crypto_budget_is_validated_without_rewriting_old_rules(self):
        model.validate(self.current,self.baseline)
        changed = copy.deepcopy(self.current)
        changed["optimization"]["constraints"]["crypto_cap"] = .03
        changed["optimization"]["eligible_funds"].append("FEQT")
        changed["results"]["proposal"]["weights"] = {"FEQT":1.}
        changed["results"]["proposal"]["crypto"] = .032
        with self.assertRaisesRegex(ValueError,"cryptocurrency"):
            model.validate(changed,self.baseline)

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "Numerical research dependencies not installed")
    def test_information_objective_changes_selection_before_reporting(self):
        import numpy as np
        config = model.read(ROOT / "data/fnb-model.json")
        names = list("ABCDEF")
        config["funds"] = {t: {"max_weight": .35} for t in names}
        geo, sector = self.current["universe"]["ref_geo"], self.current["universe"]["ref_sector"]
        data = {"funds": {"VEQT": {"geo": geo, "sector": sector}, **{
            t: {"assets": {"equity": 1., "crypto": 0.}, "geo": geo, "sector": sector, "mer": .002} for t in names}}}
        rng = np.random.default_rng(123)
        common = rng.normal(0, .025, 36)
        returns = {t: (mu + common * (1 + .1*i) + rng.normal(0, .008 + .003*i, 36)).tolist()
            for i, (t, mu) in enumerate(zip(names, [.02, .018, .017, .016, .015, .014]))}
        returns["FEQT"] = (.017 + common * .8 + rng.normal(0, .013, 36)).tolist()
        benchmark = (.015 + common).tolist()
        config["optimization"]["objective"] = "regularized_sharpe"
        previous = model.optimize(returns, names, data, config, benchmark, .025)
        config["optimization"]["objective"] = "joint_sharpe_information"
        joint = model.optimize(returns, names, data, config, benchmark, .025)
        self.assertNotEqual(previous, joint)
        def ir(weights):
            rr = [sum(w * returns[t][i] for t, w in weights.items()) for i in range(36)]
            return model.period_stats(rr, returns["FEQT"], .025)["information"]
        self.assertGreater(ir(joint), ir(previous))
        returns["FEQT"].pop()
        with self.assertRaisesRegex(ValueError, "aligned FEQT"):
            model.optimize(returns, names, data, config, benchmark, .025)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Permanent, append-only paper investments; deliberately separate from backtests.

Frozen fractional units, buy and hold, cash distributions reinvested at the
ex-date close. No target-weight rebalancing. Every accepted session is hashed
and committed; later research and vendor history revisions never replay it.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import date, datetime, time, timedelta
import hashlib
import json
import math
from pathlib import Path
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

try:
    from .fnb_sources import Client, FID, previous_trading_day
except ImportError:
    from fnb_sources import Client, FID, previous_trading_day

TZ = ZoneInfo("America/Toronto")
START = "2026-10-19"
CAPITAL = 10000.
BENCHMARKS = ["FEQT", "VEQT", "VGRO", "VBAL"]
BASELINE = "data/fnb-history/2026-10.json"
METHOD = "buy_hold_fractional_ex_date_close_v1"
FIDELITY_MARKET_SOURCE = "Fidelity Investments Canada"
FIDELITY_HISTORY = "https://fidcaapi.fidelity.ca/FidcaAPI/api/fund/historicalPrices/EN"
YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/"


def read(path):
    return json.loads(Path(path).read_text())


def write(path, value):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    temporary.replace(path)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def trading_day(day):
    return previous_trading_day(day) == day


def next_session(day):
    day += timedelta(days=1)
    while not trading_day(day): day += timedelta(days=1)
    return day


def completed_session(now):
    now = now.astimezone(TZ)
    # First attempt fifteen minutes after the regular close. Missing published
    # observations still fail collection and are picked up by scheduled retries.
    day = now.date() if now.time() >= time(16, 15) else now.date() - timedelta(days=1)
    while not trading_day(day): day -= timedelta(days=1)
    return day


def regular_close(day):
    return time(13) if day.month == 12 and day.day == 24 else time(16)


def publication_launch(published):
    published = datetime.fromisoformat(published.replace("Z", "+00:00")).astimezone(TZ)
    day = published.date()
    close = regular_close(day)
    if not trading_day(day) or published.time() >= close: return next_session(day)
    return day


def definition(key, result, launch, source, kind="portfolio", published=None):
    weights = result["weights"]
    if abs(sum(weights.values()) - 1) > 1e-8 or any(not math.isfinite(w) or w <= 0 for w in weights.values()):
        raise ValueError("Invalid launch weights: " + key)
    d = {"id": key, "name": result.get("name") or result.get("label") or key, "color": result["color"], "kind": kind,
         "launch_date": launch, "capital": CAPITAL, "currency": "CAD", "weights": dict(sorted(weights.items())),
         "definition_source": source, "published_at": published, "method": METHOD}
    return {**d, "definition_sha256": digest(d)}


def benchmark_ids(registry):
    return [a["id"] for a in registry["accounts"] if a["kind"] == "benchmark"]


def register(root, registry):
    """Only add new identities. Never edit a definition after registration."""
    registry = deepcopy(registry)
    known = {a["id"] for a in registry["accounts"]}
    initial = read(root / BASELINE)
    candidates = [definition("savy-" + k, initial["results"][k], START, BASELINE) for k in initial["custom_order"]]
    candidates += [definition(k, initial["results"][k], START, BASELINE, "benchmark") for k in BENCHMARKS]
    for file in sorted((root / "data/fnb-history").glob("????-??.json")):
        d = read(file); opt = d["optimization"]; month = opt["month"]
        launch = START if month == "2026-10" else publication_launch(opt["generated_at"]).isoformat()
        candidates.append(definition("proposal-" + month, d["results"]["proposal"], launch,
                                     file.relative_to(root).as_posix(), published=opt["generated_at"]))
    import robust_fnb
    import recommended_fnb
    import prospective_portfolios
    for module in (robust_fnb, recommended_fnb, prospective_portfolios):
        for catalog in module.catalogs(root):
            module.validate_catalog(catalog)
            launch = publication_launch(catalog["published_at"]).isoformat()
            for portfolio in catalog["portfolios"]:
                candidates.append(definition(portfolio["id"], portfolio, launch, catalog["catalog_path"],
                                             published=catalog["published_at"]))
    import benchmark_fnb
    for catalog in benchmark_fnb.catalogs(root):
        benchmark_fnb.validate_catalog(catalog)
        launch = publication_launch(catalog["published_at"]).isoformat()
        for p in catalog["benchmarks"]:
            candidates.append(definition(p["id"], p, launch, catalog["catalog_path"], "benchmark", catalog["published_at"]))
    for candidate in candidates:
        if candidate["id"] not in known:
            registry["accounts"].append(candidate); known.add(candidate["id"])
        else:
            existing = next(a for a in registry["accounts"] if a["id"] == candidate["id"])
            if candidate != existing: raise ValueError("Frozen account definition changed: " + candidate["id"])
    return registry


def parse_prices(payload, symbol, first, last, fallback=None, prefer_fallback=False):
    """Recover contemporaneous closes from Yahoo's split-adjusted Close series.

    Yahoo retrospectively splits BOTH Close and historical dividend amounts.
    Undo all subsequent splits inside this through-today response, then apply
    each event exactly once to the units held on that session.
    """
    if payload.get("chart", {}).get("error"): raise ValueError(str(payload["chart"]["error"]))
    d = payload["chart"]["result"][0]; meta = d["meta"]
    if meta.get("symbol") != symbol or meta.get("currency") != "CAD" or meta.get("instrumentType") != "ETF":
        raise ValueError("Unexpected CAD ETF identity: " + symbol)
    if meta.get("exchangeTimezoneName") != "America/Toronto": raise ValueError("Unexpected listing timezone")
    day_of = lambda ts: datetime.fromtimestamp(int(ts), TZ).date().isoformat()
    events = d.get("events", {}); splits = {}; distributions = {}
    for event in events.get("splits", {}).values():
        day = day_of(event["date"]); ratio = float(event["numerator"]) / float(event["denominator"])
        if not math.isfinite(ratio) or ratio <= 0: raise ValueError("Invalid split")
        splits[day] = splits.get(day, 1.) * ratio
    for kind in ["dividends", "capitalGains"]:
        for event in events.get(kind, {}).values():
            day = day_of(event["date"]); amount = float(event["amount"])
            if not math.isfinite(amount) or amount < 0: raise ValueError("Invalid distribution")
            distributions[day] = distributions.get(day, 0.) + amount
    quote_data = d["indicators"]["quote"][0]
    adjusted = d["indicators"].get("adjclose", [{}])[0].get("adjclose", [])
    if len(adjusted) != len(d["timestamp"]): raise ValueError("Missing adjusted-close cross-check")
    out = {}
    observations = {day_of(ts): i for i, ts in enumerate(d["timestamp"])}
    for day in sorted(set(observations) | set(fallback or {})):
        if not first <= day <= last: continue
        i = observations.get(day)
        close, adj = (quote_data["close"][i], adjusted[i]) if i is not None else (None, None)
        replacement = (fallback or {}).get(day) if prefer_fallback or close is None or adj is None else None
        if replacement: close, adj = replacement["close"], replacement["adjusted_close"]
        if close is None or adj is None: continue
        if not all(math.isfinite(x) and x > 0 for x in [close, adj]): raise ValueError("Invalid close")
        later = math.prod(ratio for sd, ratio in splits.items() if sd > day)
        out[day] = {"close": close if replacement else close * later, "adjusted_close": adj,
            "distribution": distributions.get(day, 0.) * later, "split": splits.get(day, 1.),
            "symbol": symbol, "source_url": replacement["source_url"] if replacement else "https://finance.yahoo.com/quote/" + quote(symbol) + "/history/",
            "price_source": "TMX Money" if replacement else "Yahoo Finance", "corporate_actions_source": "Yahoo Finance"}
    return out


def tmx_closes(client, ticker, first, last):
    """Dated official-market history, never a live quote or an old last sale.

    This is the same public history query used by the TMX Money quote page.
    Raw/adjusted observations are fetched together for the same listed ETF.
    """
    query = """query($symbol:String!,$start:String,$end:String,$limit:Int){
      identity:getQuoteBySymbol(symbol:$symbol){symbol currency datatype}
      raw:getCompanyPriceHistory(symbol:$symbol,start:$start,end:$end,limit:$limit,adjusted:false,unadjusted:true){datetime closePrice}
      adjusted:getCompanyPriceHistory(symbol:$symbol,start:$start,end:$end,limit:$limit,adjusted:true,unadjusted:false){datetime closePrice}}"""
    payload = {"query": query, "variables": {"symbol": ticker, "start": first, "end": last,
        "limit": max(20, (date.fromisoformat(last) - date.fromisoformat(first)).days + 1)}}
    d = client.json("https://app-money.tmx.com/graphql", payload)["data"]
    identity = d["identity"]
    if identity["symbol"] != ticker or identity["currency"] != "CAD" or identity["datatype"].lower() != "etf":
        raise ValueError("Unexpected TMX CAD ETF identity")
    adjusted = {row["datetime"][:10]: row["closePrice"] for row in d["adjusted"]}
    return {row["datetime"][:10]: {"close": row["closePrice"], "adjusted_close": adjusted[row["datetime"][:10]],
        "source_url": "https://money.tmx.com/en/quote/" + quote(ticker)} for row in d["raw"]
        if row["datetime"][:10] in adjusted and row["closePrice"] is not None and adjusted[row["datetime"][:10]] is not None}


FIDELITY_LISTING_EXCHANGE = {".NE": "Cboe CA", ".TO": "Toronto Stock Exchange"}


def fidelity_market_close(client, ticker, day, symbol=None):
    symbol = symbol or ticker + ".NE"
    exchange = FIDELITY_LISTING_EXCHANGE.get(symbol[-3:])
    if not exchange or symbol[:-3] != ticker:
        raise ValueError("Unexpected Fidelity CAD listing symbol")
    source_url = FID + "fund/EN/" + quote(ticker)
    fund = client.json(source_url)
    series = fund["series"]["L"]
    market = series["etfMarketPrice"]
    if (fund.get("axisCode") != ticker or fund.get("etf") is not True
            or series.get("axisCd") != ticker or series.get("currency") != "CAD"
            or series.get("exchangeName") != exchange or market.get("priceAmtDt") != day):
        raise ValueError("Missing dated Fidelity CAD market price on the expected exchange")
    close = float(market["priceAmt"].removeprefix("$").replace(",", ""))
    if not math.isfinite(close) or close <= 0:
        raise ValueError("Invalid Fidelity market price")
    return {"source": FIDELITY_MARKET_SOURCE, "source_url": source_url, "date": day, "close": close}


def fidelity_history_url(ticker, first, last):
    params = {"locale": "EN", "historical_from": first, "historical_to": last, "fund_code": ticker}
    return FIDELITY_HISTORY + "?" + urlencode(params)


def yahoo_prices_url(symbol, first, last, interval="1d"):
    params = {"period1": int(datetime.combine(date.fromisoformat(first), time(), TZ).timestamp()),
              "period2": int(datetime.combine(date.fromisoformat(last) + timedelta(days=1), time(), TZ).timestamp()),
              "interval": interval}
    if interval == "1d":
        params["events"] = "div,splits,capitalGains"
    else:
        params["includePrePost"] = "false"
    return YAHOO_CHART + quote(symbol) + "?" + urlencode(params)


def cboe_quote_url(symbol):
    return "https://www-api.cboe.com/ca/equities/securities-1/" + quote(symbol.removesuffix(".NE")) + "/quote/"


def valid_cboe_close_confirmation(evidence, symbol, session, close):
    """The public exchange quote's prev_close must refer to the target session."""
    try:
        seen = datetime.fromisoformat(evidence["observed_at"])
        target = previous_trading_day(seen.astimezone(TZ).date() - timedelta(days=1)).isoformat()
        return (symbol.endswith(".NE") and seen.tzinfo is not None and target == session
            and evidence["date"] == session and evidence["source"] == "Cboe Canada"
            and evidence["source_url"] == cboe_quote_url(symbol)
            and evidence["field"] == "prev_close" and evidence["state"] == "Closed"
            and evidence["symbol"] == symbol.removesuffix(".NE")
            and abs(float(evidence["close"]) - close) <= .0001)
    except (AttributeError, KeyError, TypeError, ValueError):
        return False


def corroborated_cboe_fidelity_pair(client, ticker, symbol, first, last, expected, anchor, daily, tmx=None):
    # Keep the archive fixed. One whole issuer window supplies continuity; the
    # listing exchange confirms the new close. For the older observation,
    # prefer the immutable, already corroborated issuer close; otherwise
    # require Yahoo to corroborate the full window, as before.
    try:
        if (symbol != ticker + ".NE" or expected != [first, last] or first != anchor["date"]
                or next_session(date.fromisoformat(first)).isoformat() != last):
            raise ValueError("Expected one adjacent Cboe session")
        if any(daily[d]["split"] != 1 or daily[d]["distribution"] != 0 or
               not math.isclose(daily[d]["adjusted_close"], daily[d]["close"], abs_tol=.0001, rel_tol=0)
               for d in expected):
            raise ValueError("Cannot bridge a corporate action")
        latest = fidelity_market_close(client, ticker, last, symbol=symbol)
        source_url = fidelity_history_url(ticker, first, last)
        rows = client.json(source_url)["fundHistory"]
        market = {}
        for row in rows:
            day = datetime.strptime(row["asAtDate"], "%d-%b-%Y").date().isoformat()
            value = row["mktPrice"]
            if (day not in expected or day in market or row.get("axisCode") != ticker or row.get("fundCode") != ticker
                    or row.get("fundSeries") != "L" or type(value) not in (int, float) or not math.isfinite(value) or value <= 0):
                raise ValueError("Invalid issuer history")
            market[day] = value
        if set(market) != set(expected) or abs(market[last] - latest["close"]) > .0001:
            raise ValueError("Issuer history and dated market quote disagree")
        older_proof = anchor.get("close_confirmation")
        anchored = (anchor.get("price_source") == FIDELITY_MARKET_SOURCE
                    and abs(market[first] - anchor["close"]) <= .0001
                    and valid_cboe_close_confirmation(older_proof, symbol, first, market[first]))
        if not anchored and abs(market[first] - daily[first]["close"]) > .0001:
            raise ValueError("Older issuer and daily close disagree")
        q = client.json(cboe_quote_url(symbol))["data"]
        if (q.get("symb_name") != ticker or q.get("primary_listing_exchange") != "Cboe Canada"):
            raise ValueError("Unexpected Cboe quote identity")
        seen = datetime.fromisoformat(q["ts"]).replace(tzinfo=TZ)
        evidence = {"source": "Cboe Canada", "source_url": cboe_quote_url(symbol), "date": last,
                    "observed_at": seen.isoformat(), "field": "prev_close", "state": q["state"],
                    "symbol": ticker, "close": float(q["prev_close"]), "window": [first, last],
                    "older_yahoo_close": daily[first]["close"], "older_fidelity_close": market[first]}
        if anchored:
            evidence["older_archived_cboe"] = {k: older_proof[k] for k in ("source", "source_url", "date", "observed_at", "field", "state", "symbol", "close")}
        if (seen > datetime.now(TZ) + timedelta(minutes=5)
                or not valid_cboe_close_confirmation(evidence, symbol, last, market[last])):
            raise ValueError("Cboe previous close does not corroborate the target date")
        pair = {}
        for day, close in market.items():
            comparison = {p["price_source"]: {"close": p["close"], "source_url": p["source_url"]}
                          for p in (daily[day], (tmx or {}).get(day)) if p}
            pair[day] = {"close": close, "adjusted_close": close, "distribution": 0., "split": 1.,
                         "symbol": symbol, "price_source": FIDELITY_MARKET_SOURCE, "source_url": source_url,
                         "corporate_actions_source": "Yahoo Finance", "daily_close_candidates": comparison}
        pair[last]["close_confirmation"] = evidence
        return pair
    except (AttributeError, IndexError, KeyError, TypeError, ValueError) as exc:
        raise ValueError("Unconfirmed Cboe closing window: " + ticker + "; " + str(exc)) from exc


def valid_fidelity_price(price, session):
    evidence = price["close_confirmation"]
    first, last = evidence["window"]
    symbol = price["symbol"]
    if evidence.get("source") == "Cboe Canada":
        return (last == session and next_session(date.fromisoformat(first)).isoformat() == last
            and price["source_url"] == fidelity_history_url(symbol.removesuffix(".NE"), first, last)
            and price["corporate_actions_source"] == "Yahoo Finance"
            and price["split"] == 1 and price["distribution"] == 0 and price["adjusted_close"] == price["close"]
            and ((valid_cboe_close_confirmation(evidence["older_archived_cboe"], symbol, first, evidence["older_fidelity_close"])
                  if "older_archived_cboe" in evidence
                  else abs(evidence["older_fidelity_close"] - evidence["older_yahoo_close"]) <= .0001))
            and valid_cboe_close_confirmation(evidence, symbol, session, price["close"]))
    regular_minute = datetime.combine(date.fromisoformat(session), regular_close(date.fromisoformat(session)), TZ) - timedelta(minutes=1)
    return (symbol.endswith(".NE") and first <= session <= last
        and price["source_url"] == fidelity_history_url(symbol.removesuffix(".NE"), first, last)
        and price["corporate_actions_source"] == evidence["source"] == "Yahoo Finance"
        and price["split"] == 1 and price["distribution"] == 0 and price["adjusted_close"] == price["close"]
        and evidence["source_url"] == yahoo_prices_url(symbol, first, last, "1m")
        and evidence["regular_minute"] == regular_minute.isoformat()
        and math.isfinite(evidence["close"]) and abs(evidence["close"] - price["close"]) <= .0001)


def corroborated_fidelity_window(client, ticker, symbol, first, last, expected, anchor, daily, tmx=None):
    """Use one dated market-price series for the full adjacent window.

    This is a fallback only: the issuer's actual market price (not NAV) must
    match the independent last regular one-minute bar on every session, and
    the archived close must still agree. Never infer a missing close or use
    this nominal-price fallback across a corporate action.
    """
    try:
        if not expected or first != anchor["date"] or not set(expected).issubset(daily):
            raise ValueError("Missing daily corporate-action data")
        if (date.fromisoformat(last) - date.fromisoformat(first)).days >= 7:
            raise ValueError("Window exceeds recent minute data")
        for day in expected:
            p = daily[day]
            if p["split"] != 1 or p["distribution"] != 0 or not math.isclose(p["adjusted_close"], p["close"], abs_tol=.0001, rel_tol=0):
                raise ValueError("Corporate actions require the normal adjusted-close path")
        fund = client.json(FID + "fund/EN/" + quote(ticker))
        listing = fund["series"]["L"]
        if (symbol != ticker + ".NE" or fund.get("axisCode") != ticker or fund.get("etf") is not True
                or listing.get("axisCd") != ticker or listing.get("currency") != "CAD" or listing.get("exchangeName") != "Cboe CA"):
            raise ValueError("Unexpected Fidelity CAD Cboe listing")
        source_url = fidelity_history_url(ticker, first, last)
        market = {}
        for row in client.json(source_url)["fundHistory"]:
            day = datetime.strptime(row["asAtDate"], "%d-%b-%Y").date().isoformat()
            close = row["mktPrice"]
            if (day not in expected or day in market or row.get("axisCode") != ticker or row.get("fundCode") != ticker
                    or row.get("fundSeries") != "L" or type(close) not in (float, int) or not math.isfinite(close) or close <= 0):
                raise ValueError("Unexpected dated Fidelity market-price record")
            market[day] = close
        if set(market) != set(expected) or abs(market[first] - anchor["close"]) > .0001:
            raise ValueError("Incomplete Fidelity history or archived price disagreement")

        chart_url = yahoo_prices_url(symbol, first, last, "1m")
        chart = client.json(chart_url)["chart"]
        if chart.get("error") or len(chart["result"]) != 1:
            raise ValueError("Missing regular Yahoo minute history")
        d = chart["result"][0]; meta = d["meta"]
        if (meta.get("symbol"), meta.get("currency"), meta.get("instrumentType"), meta.get("exchangeName"),
                meta.get("exchangeTimezoneName"), meta.get("dataGranularity")) != (symbol, "CAD", "ETF", "NEO", "America/Toronto", "1m"):
            raise ValueError("Unexpected Canadian minute history")
        regular_ends = {p["end"] for group in meta["tradingPeriods"] for p in group}
        bars = dict(zip(d["timestamp"], d["indicators"]["quote"][0]["close"], strict=True))
        if len(bars) != len(d["timestamp"]):
            raise ValueError("Duplicate minute timestamp")

        out = {}
        for day, close in market.items():
            session = date.fromisoformat(day)
            end = datetime.combine(session, regular_close(session), TZ)
            minute = end - timedelta(minutes=1)
            observed = bars.get(int(minute.timestamp()))
            if (int(end.timestamp()) not in regular_ends or type(observed) not in (float, int)
                    or not math.isfinite(observed) or abs(observed - close) > .0001):
                raise ValueError("Fidelity and final regular Yahoo bar disagree: " + day)
            comparison = {p["price_source"]: {"close": p["close"], "source_url": p["source_url"]}
                          for p in (daily[day], (tmx or {}).get(day)) if p}
            out[day] = {"close": close, "adjusted_close": close, "distribution": 0., "split": 1.,
                        "symbol": symbol, "price_source": FIDELITY_MARKET_SOURCE, "source_url": source_url,
                        "corporate_actions_source": "Yahoo Finance", "daily_close_candidates": comparison,
                        "close_confirmation": {"source": "Yahoo Finance", "source_url": chart_url,
                                               "regular_minute": minute.isoformat(), "close": observed, "window": [first, last]}}
        return out
    except (AttributeError, IndexError, KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"Unconfirmed historical close revision: {ticker}; {exc}") from exc


def collect(config, tickers, first, last, client=None, preferred_tmx=(), anchors=None):
    client = client or Client()
    def one(ticker):
        fund = config["funds"][ticker]
        symbol = fund["quote_symbol"]
        # Request through NOW, even during catch-up: future splits alter vendor history.
        payload = client.json(yahoo_prices_url(symbol, first, last))
        yahoo = parse_prices(payload, symbol, first, last)
        parsed = yahoo
        expected = []; day = date.fromisoformat(first)
        while day.isoformat() <= last:
            if trading_day(day): expected.append(day.isoformat())
            day += timedelta(days=1)
        anchor = (anchors or {}).get(ticker)
        revised = anchor and anchor["date"] in yahoo and abs(yahoo[anchor["date"]]["close"] / anchor["close"] - 1) > .0001
        fidelity_cboe = fund.get("provider") == "fidelity" and symbol == ticker + ".NE"
        fidelity_listed = fund.get("provider") == "fidelity" and symbol[:-3] == ticker and symbol[-3:] in FIDELITY_LISTING_EXCHANGE
        from_issuer = fidelity_cboe and anchor and anchor.get("price_source") == FIDELITY_MARKET_SOURCE
        def corroborate(tmx=None):
            try:
                return corroborated_fidelity_window(client, ticker, symbol, first, last, expected, anchor, yahoo, tmx)
            except ValueError as exc:
                if not fidelity_cboe or expected != [first, last]:
                    raise
                try:
                    return corroborated_cboe_fidelity_pair(client, ticker, symbol, first, last, expected, anchor, yahoo, tmx)
                except ValueError as exchange_error:
                    raise ValueError(str(exc) + "; " + str(exchange_error)) from exchange_error
        if ticker in preferred_tmx or revised or any(day not in parsed for day in expected):
            # TMX migrated these verified CAD Cboe listings to its NEO-L
            # quote identity. The old :CC may return history but no identity.
            # Keep other listings and all historical price checks unchanged.
            market_symbol = ticker
            if symbol.endswith(".NE"):
                market_symbol += ":AQL" if fidelity_cboe and ticker in {
                    "FBAL", "FCIN", "FCMO", "FCUL", "FEQT", "FGRO", "FINN",
                } else ":CC"
            try:
                official = tmx_closes(client, market_symbol, first, last)
                if any(day not in official for day in expected):
                    raise ValueError("Missing consistent TMX closing history: " + ticker)
            except ValueError:
                if from_issuer:
                    return ticker, corroborate()
                raise
            # Use one source for both ends of each return. Mixing a newly
            # populated Yahoo anchor with an accepted TMX close can fabricate a
            # revision even when TMX still confirms the immutable ledger price.
            parsed = parse_prices(payload, symbol, first, last, official, prefer_fallback=True)
            if anchor and anchor["date"] in parsed and abs(parsed[anchor["date"]]["close"] / anchor["close"] - 1) > .0001:
                if from_issuer:
                    return ticker, corroborate(parsed)
                revised_day = anchor["date"]
                following = next_session(date.fromisoformat(revised_day)).isoformat()
                if revised_day not in yahoo or following not in parsed:
                    raise ValueError("Unconfirmed historical close revision: " + ticker)
                tmx = parsed
                historical_agreement = abs(yahoo[revised_day]["close"] / tmx[revised_day]["close"] - 1) <= .0001
                if not historical_agreement and (following not in yahoo or anchor.get("price_source") not in {"Yahoo Finance", "TMX Money"}):
                    raise ValueError("Unconfirmed historical close revision: " + ticker)

                # TMX supplies the adjacent pair when the latest Yahoo observation is late.
                # A published disagreement needs the dated market price for the same listing.
                issuer = None
                if following in yahoo and abs(yahoo[following]["close"] / tmx[following]["close"] - 1) > .0001:
                    if not fidelity_listed:
                        raise ValueError("Unconfirmed historical close revision: " + ticker)
                    try:
                        issuer = fidelity_market_close(client, ticker, following, symbol=symbol)
                    except (AttributeError, KeyError, TypeError, ValueError) as exc:
                        if fidelity_cboe:
                            return ticker, corroborate(tmx)
                        raise ValueError("Unconfirmed historical close revision: " + ticker) from exc
                    confirmed = [history for history in (yahoo, tmx)
                                 if abs(history[following]["close"] / issuer["close"] - 1) <= .0001]
                    if len(confirmed) != 1 or not set(expected).issubset(confirmed[0]):
                        if fidelity_cboe:
                            return ticker, corroborate(tmx)
                        raise ValueError("Unconfirmed historical close revision: " + ticker)
                    parsed = confirmed[0]
                verification = {
                    "date": revised_day, "accepted_close": anchor["close"],
                    "next_date": following, "next_close": parsed[following]["close"],
                    "evidence": [{"source": "Yahoo Finance", "source_url": yahoo[revised_day]["source_url"],
                                  "close": yahoo[revised_day]["close"], "next_close": yahoo.get(following, {}).get("close")},
                                 {"source": "TMX Money", "source_url": tmx[revised_day]["source_url"],
                                  "close": tmx[revised_day]["close"], "next_close": tmx[following]["close"]}]}
                if issuer:
                    verification["next_close_confirmation"] = issuer
                if historical_agreement:
                    verification.update(revised_close=parsed[revised_day]["close"], yahoo_next_close_available=following in yahoo,
                        confirmation=("Revised historical close confirmed by Yahoo and TMX. Fidelity's dated market price confirms the new close."
                                      if issuer else "Revised historical close confirmed by Yahoo and TMX; adjacent closes taken together from TMX."))
                    parsed[revised_day]["verified_revision"] = verification
                else:
                    verification.update(accepted_source=anchor["price_source"], historical_close_confirmed=False,
                        comparison_close=parsed[revised_day]["close"],
                        confirmation=("Fidelity's dated market price corroborates the new close."
                                      if issuer else "New adjacent close confirmed by Yahoo and TMX.")
                                     + " Historical sources disagree; accepted historical value and units retained.")
                    parsed[revised_day]["verified_source_change"] = verification
        return ticker, parsed
    with ThreadPoolExecutor(max_workers=4) as pool: return dict(pool.map(one, sorted(tickers)))


def calculate(account, prices, previous=None):
    if previous is None:
        units = {t: account["capital"] * w / prices[t]["close"] for t, w in account["weights"].items()}
    else:
        units = {t: u * prices[t]["split"] * (1 + prices[t]["distribution"] / prices[t]["close"])
                 for t, u in previous["units"].items()}
    return {"value": sum(u * prices[t]["close"] for t, u in units.items()), "units": units}


def valid_source_change(change, anchor, old, previous_day, day, price):
    evidence = change.get("evidence", [])
    source = price.get("price_source")
    return (change.get("date") == previous_day and change.get("accepted_close") == old["close"]
        and old.get("price_source") == change.get("accepted_source")
        and change.get("accepted_source") in {"Yahoo Finance", "TMX Money"}
        and change.get("historical_close_confirmed") is False
        and change.get("comparison_close") == anchor["close"]
        and change.get("next_date") == day and change.get("next_close") == price["close"]
        and anchor.get("price_source") == source
        and (source == "TMX Money" or change.get("next_close_confirmation") is not None)
        and len(evidence) == 2 and {e.get("source") for e in evidence} == {"Yahoo Finance", "TMX Money"}
        and all(e.get("next_close") is not None for e in evidence)
        and valid_next_close(change, anchor, day, price)
        and all(isinstance(e.get("close"), (float, int)) and math.isfinite(e["close"]) and e["close"] > 0 for e in evidence)
        and abs(evidence[0]["close"] / evidence[1]["close"] - 1) > .0001
        and next(e["close"] for e in evidence if e["source"] == source) == anchor["close"])


def valid_next_close(verification, anchor, day, price):
    evidence = verification["evidence"]
    issuer = verification.get("next_close_confirmation")
    if issuer is None:
        return all(
            (e.get("next_close") is None and e["source"] == "Yahoo Finance" and verification.get("yahoo_next_close_available") is False)
            or (isinstance(e.get("next_close"), (float, int)) and abs(e["next_close"] / price["close"] - 1) <= .0001)
            for e in evidence)
    issuer_close = issuer.get("close") if isinstance(issuer, dict) else None
    if not isinstance(issuer_close, (float, int)) or not math.isfinite(issuer_close) or issuer_close <= 0:
        return False
    symbol = price["symbol"]
    return (symbol[-3:] in FIDELITY_LISTING_EXCHANGE and anchor["price_source"] == price["price_source"]
        and verification.get("yahoo_next_close_available", True) is True
        and issuer.get("source") == FIDELITY_MARKET_SOURCE and issuer.get("date") == day
        and issuer.get("source_url") == FID + "fund/EN/" + quote(symbol[:-3])
        and abs(issuer_close / price["close"] - 1) <= .0001
        and all(isinstance(e.get("next_close"), (float, int)) and math.isfinite(e["next_close"]) and e["next_close"] > 0
                for e in evidence)
        and [e["source"] for e in evidence if abs(e["next_close"] / issuer_close - 1) <= .0001] == [price["price_source"]])


def make_day(day, registry, quotes, previous, recorded_at):
    active = [a for a in registry["accounts"] if a["launch_date"] <= day]
    required = {t for a in active for t in a["weights"]}
    prices = {}
    for t in sorted(required):
        if day not in quotes.get(t, {}): raise ValueError(f"Missing official closing observation: {t} {day}")
        prices[t] = deepcopy(quotes[t][day])
        if previous and t in previous["prices"]:
            p, old = prices[t], previous["prices"][t]
            anchor = quotes[t].get(previous["date"])
            if not anchor: raise ValueError("Missing adjacent-session return check: " + t)
            # Adjusted levels come from ONE response, so later dividends/splits cancel.
            gross = p["adjusted_close"] / anchor["adjusted_close"]
            close_ratio = p["close"] * p["split"] / anchor["close"]
            div_ratio = p["distribution"] * p["split"] / anchor["close"]
            low = close_ratio + div_ratio
            high = close_ratio / (1 - div_ratio) if div_ratio < 1 else float("inf")
            if not min(low, high) - .0002 <= gross <= max(low, high) + .0002:
                raise ValueError("Distribution/split does not reconcile with total return: " + t)
            if abs(anchor["close"] / old["close"] - 1) > .0001:
                proof = p.get("close_confirmation", {})
                if (proof.get("source") == "Cboe Canada" and valid_fidelity_price(p, day)
                        and proof["window"][0] == previous["date"]
                        and anchor["source_url"] == p["source_url"]
                        and anchor["price_source"] == p["price_source"] == FIDELITY_MARKET_SOURCE
                        and anchor["close"] == proof["older_fidelity_close"]):
                    prices[t]["previous_close_source_change"] = {
                        "date": previous["date"], "accepted_close": old["close"], "accepted_source": old["price_source"],
                        "comparison_close": anchor["close"], "next_date": day, "next_close": p["close"],
                        "historical_close_confirmed": False,
                        "confirmation": "Fidelity historical market prices; Cboe confirms the new close. Accepted archive unchanged."}
                    continue
                change = anchor.get("verified_source_change", {})
                if valid_source_change(change, anchor, old, previous["date"], day, p):
                    prices[t]["previous_close_source_change"] = deepcopy(change)
                    continue
                revision = anchor.get("verified_revision", {})
                if (revision.get("date") != previous["date"] or revision.get("accepted_close") != old["close"] or
                    revision.get("revised_close") != anchor["close"] or revision.get("next_date") != day or
                    revision.get("next_close") != p["close"] or
                    len(revision.get("evidence", [])) != 2 or
                    {e.get("source") for e in revision["evidence"]} != {"Yahoo Finance", "TMX Money"} or
                    any(abs(e["close"] / anchor["close"] - 1) > .0001 for e in revision["evidence"]) or
                    not valid_next_close(revision, anchor, day, p)):
                    raise ValueError("Previously accepted nominal close revised: " + t)
                prices[t]["previous_close_revision"] = revision
    accounts = {}
    for a in active:
        prev = previous["accounts"].get(a["id"]) if previous else None
        if prev is None and a["launch_date"] != day: raise ValueError("Refusing a retroactive launch: " + a["id"])
        accounts[a["id"]] = calculate(a, prices, prev)
    record = {"schema_version": 1, "date": day, "recorded_at": recorded_at,
              "previous_sha256": previous["sha256"] if previous else None, "prices": prices, "accounts": accounts}
    return {**record, "sha256": digest(record)}


def validate(registry, days):
    if registry["schema_version"] != 1: raise ValueError("Registry version")
    ids = [a["id"] for a in registry["accounts"]]
    if len(set(ids)) != len(ids): raise ValueError("Duplicate account")
    for a in registry["accounts"]:
        if digest({k: v for k, v in a.items() if k != "definition_sha256"}) != a["definition_sha256"]:
            raise ValueError("Changed frozen definition")
        if a["capital"] != CAPITAL or a["method"] != METHOD or abs(sum(a["weights"].values()) - 1) > 1e-8:
            raise ValueError("Invalid investment definition")
    previous = None
    for record in days:
        if digest({k: v for k, v in record.items() if k != "sha256"}) != record["sha256"]: raise ValueError("Changed daily archive")
        expected_day = next_session(date.fromisoformat(previous["date"])).isoformat() if previous else START
        if record["date"] != expected_day or record["previous_sha256"] != (previous["sha256"] if previous else None):
            raise ValueError("Broken session chain")
        for p in record["prices"].values():
            if not all(math.isfinite(p[k]) and p[k] > 0 for k in ["close", "adjusted_close", "split"]) or not math.isfinite(p["distribution"]) or p["distribution"] < 0:
                raise ValueError("Invalid archived price or event")
            if p.get("price_source") == FIDELITY_MARKET_SOURCE and not valid_fidelity_price(p, record["date"]):
                raise ValueError("Uncorroborated Fidelity market price in ledger")
        active = [a for a in registry["accounts"] if a["launch_date"] <= record["date"]]
        if set(record["accounts"]) != {a["id"] for a in active}: raise ValueError("Incomplete daily account set")
        for a in active:
            prev = previous["accounts"].get(a["id"]) if previous else None
            expected = calculate(a, record["prices"], prev); actual = record["accounts"][a["id"]]
            if set(actual["units"]) != set(a["weights"]): raise ValueError("Holdings changed")
            for x, y in [(actual["value"], expected["value"]), *[(actual["units"][t], u) for t, u in expected["units"].items()]]:
                if not math.isfinite(x) or x <= 0 or not math.isclose(x, y, rel_tol=1e-11, abs_tol=1e-8):
                    raise ValueError("Daily investment reconciliation failed")
        previous = record


def snapshot(registry, days, config):
    accounts = []
    for a in registry["accounts"]:
        history = [{"date": d["date"], "value": d["accounts"][a["id"]]["value"]} for d in days if a["id"] in d["accounts"]]
        launch = next((d for d in days if d["date"] == a["launch_date"]), None)
        positions = []
        for t, weight in a["weights"].items():
            positions.append({"ticker": t, "name": config["funds"][t]["name"], "weight": weight,
                "close": launch["prices"][t]["close"] if launch else None,
                "units": launch["accounts"][a["id"]]["units"][t] if launch else None})
        accounts.append({**a, "history": history, "initial_positions": positions})
    issuer_confirmation = any("next_close_confirmation" in p.get(key, {})
                              for record in days for p in record["prices"].values()
                              for key in ("previous_close_revision", "previous_close_source_change"))
    revisions = "Une correction de cours historique exige l’accord de Yahoo et TMX sur le cours révisé. Les deux clôtures adjacentes viennent ensemble de TMX; si Yahoo publie aussi la suivante, elle doit concorder. Une séance Yahoo absente est signalée, jamais inventée."
    source_changes = "Si les fournisseurs divergent sur une ancienne clôture, un changement vers TMX exige leur accord sur la nouvelle clôture adjacente. L’écart historique reste non confirmé et est signalé séparément."
    if issuer_confirmation:
        revisions = "Une correction de cours historique exige l’accord de Yahoo et TMX sur le cours révisé. Si les fournisseurs divergent sur la nouvelle clôture d’un FNB Fidelity coté à Cboe Canada, le cours de marché daté de l’émetteur doit corroborer une seule des deux séries. Les deux clôtures adjacentes proviennent de la même série."
        source_changes = "Si les fournisseurs divergent sur une ancienne clôture, deux sources doivent corroborer le nouveau cours. Le registre signale séparément l’écart historique."
    if any(p.get("close_confirmation") for record in days for p in record["prices"].values()):
        revisions += " Si les séries quotidiennes ne concordent pas, l’historique de cours de marché Fidelity est utilisé sur une fenêtre sans distribution ni fractionnement, seulement si la dernière minute régulière Yahoo confirme chaque cours et que l’ancre archivée concorde."
    if any(p.get("symbol", "").endswith(".TO") and "next_close_confirmation" in p.get(key, {})
           for record in days for p in record["prices"].values()
           for key in ("previous_close_revision", "previous_close_source_change")):
        revisions = revisions.replace("coté à Cboe Canada", "coté à Cboe Canada ou à la TSX")
    if any(p.get("close_confirmation", {}).get("source") == "Cboe Canada"
           for record in days for p in record["prices"].values()):
        revisions += " Le cours de clôture daté de la bourse de cotation peut aussi corroborer la nouvelle séance Fidelity; le cours déjà archivé reste inchangé."
    return {"schema_version": 1, "currency": "CAD", "capital": CAPITAL, "inception": START,
            "as_of": days[-1]["date"] if days else None, "updated_at": days[-1]["recorded_at"] if days else None,
            "ledger_sha256": days[-1]["sha256"] if days else None, "benchmarks": benchmark_ids(registry), "accounts": accounts,
            "methodology": {"model": METHOD, "distributions": "Distributions en espèces réinvesties en parts fractionnaires à la clôture de la date ex-distribution; fractionnements appliqués aux parts. Aucun rééquilibrage.",
                "costs": "CAD, frais internes des FNB inclus dans leurs cours; courtage, fiscalité et écarts d’exécution exclus.",
                "history": "Registre quotidien figé, distinct des backtests. Les nouvelles optimisations ont leur propre date de lancement et ne remplacent aucun compte.",
                "source": "Clôtures quotidiennes Yahoo Finance, complétées par l’historique daté TMX Money si nécessaire; distributions et fractionnements Yahoo Finance, contrôle par clôtures ajustées.",
                "source_url": "https://help.yahoo.com/kb/SLN28256.html", "schedule": "Premier passage automatique à 16 h 30 (Québec); reprises à 16 h 45, 17 h 15, 18 h 37, 21 h 37, 6 h 17 et 7 h 47. Séances complètes uniquement, selon la disponibilité des clôtures et le délai du planificateur.",
                "source_changes": source_changes + " Les valeurs et parts déjà enregistrées restent figées; le rendement de transition peut inclure un écart de source.",
                "revisions": revisions + " La correction est consignée dans la séance suivante. Les cours, parts et valeurs déjà archivés restent figés; le rendement quotidien relie les deux valeurs réellement enregistrées."}}


def load_state(root):
    directory = root / "data/fnb-performance"
    file = directory / "registry.json"
    paths = sorted((directory / "days").glob("????-??-??.json"))
    if not file.exists() and (paths or (root / "data/fnb-performance.json").exists()):
        raise ValueError("Registry missing: refusing to reset existing investments")
    registry = read(file) if file.exists() else {"schema_version": 1, "accounts": []}
    days = [read(path) for path in paths]
    validate(registry, days)
    return registry, days


def run(root, now, sources=None):
    registry, days = load_state(root)
    registry = register(root, registry)
    last = completed_session(now)
    day = next_session(date.fromisoformat(days[-1]["date"])) if days else date.fromisoformat(START)
    additions = []
    if day <= last:
        first = days[-1]["date"] if days else START
        required = {t for a in registry["accounts"] if a["launch_date"] <= last.isoformat() for t in a["weights"]}
        preferred_tmx = {t for t,p in (days[-1]["prices"].items() if days else []) if p.get("price_source") == "TMX Money"}
        anchors = {t: {"date": days[-1]["date"], "close": p["close"], "price_source": p.get("price_source"), "close_confirmation": p.get("close_confirmation")} for t,p in days[-1]["prices"].items()} if days else {}
        quotes = sources if sources is not None else collect(read(root / "data/fnb-model.json"), required, first, last.isoformat(), preferred_tmx=preferred_tmx, anchors=anchors)
        while day <= last:
            record = make_day(day.isoformat(), registry, quotes, (additions or days or [None])[-1], now.isoformat(timespec="seconds"))
            additions.append(record); day = next_session(day)
    validate(registry, days + additions)
    data = snapshot(registry, days + additions, read(root / "data/fnb-model.json"))
    for record in additions:
        path = root / "data/fnb-performance/days" / (record["date"] + ".json")
        if path.exists(): raise ValueError("Refusing to overwrite a daily archive")
        write(path, record)
    write(root / "data/fnb-performance/registry.json", registry)
    write(root / "data/fnb-performance.json", data)
    status_file = root / "data/fnb-performance-status.json"
    old = read(status_file) if status_file.exists() else {}
    if additions or old.get("status") != "current" or old.get("expected_session") != last.isoformat():
        write(status_file, {"schema_version": 1, "status": "current", "checked_at": now.isoformat(timespec="seconds"),
            "as_of": data["as_of"], "expected_session": last.isoformat(), "added_sessions": len(additions)})
    print(f"Permanent FNB tracking: {len(registry['accounts'])} accounts; {len(additions)} new sessions; as of {data['as_of']}")
    return data


def main():
    p = argparse.ArgumentParser(); p.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1]); p.add_argument("--check", action="store_true")
    args = p.parse_args(); root = args.root
    if args.check:
        registry, days = load_state(root)
        if not registry["accounts"]: raise ValueError("Missing performance registry")
        # Research may have just published a new identity. Check frozen existing
        # definitions now; collection below is responsible for adding new ones.
        register(root, registry)
        if read(root / "data/fnb-performance.json") != snapshot(registry, days, read(root / "data/fnb-model.json")):
            raise ValueError("Performance snapshot disagrees with permanent ledger")
        print("Validated permanent FNB ledger:", len(days), "sessions"); return 0
    now = datetime.now(TZ)
    # Save launch definitions even if the first official close is late. Empty
    # histories are explicitly pending, never substituted with an older price.
    registry, days = load_state(root)
    registered = register(root, registry)
    if registered != registry:
        write(root / "data/fnb-performance/registry.json", registered)
        write(root / "data/fnb-performance.json", snapshot(registered, days, read(root / "data/fnb-model.json")))
    try: run(root, now)
    except Exception as exc:
        write(root / "data/fnb-performance-status.json", {"schema_version": 1, "status": "retrying", "checked_at": now.isoformat(timespec="seconds"),
            "expected_session": completed_session(now).isoformat(), "message": "Clôtures incomplètes : dernier historique validé conservé. Reprise automatique.", "error": str(exc)[:1600]})
        raise
    return 0


if __name__ == "__main__": raise SystemExit(main())


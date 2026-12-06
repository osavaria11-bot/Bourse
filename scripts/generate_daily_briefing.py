#!/usr/bin/env python3
"""Collect published macro and commodity observations, with per-series fallback.

The NY Fed historical workbook uses xlrd. No credentials or browser proxies.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import re
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
TIMEOUT_SECONDS = 20
RETRY_ATTEMPTS = 3
HISTORY_YEARS = 10
BRIEFING_IDS = ["CPIAUCSL", "PCEPILFE", "V41690973", "V108785715", "V108785714", "UNRATE", "V2062815", "ICSA", "IC4WSA", "PAYEMS", "GDPC1", "DFEDTARL", "DFEDTARU", "DGS10", "DFII10", "T10Y2Y", "VIXCLS", "DEXCAUS", "V39079"]
BANK_POLICY_URL = "https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/"
CANADA_LABOUR_URL = "https://www150.statcan.gc.ca/t1/tbl1/fr/tv.action?pid=1410028701"
NUMERCO_URANIUM_URL = "https://numerco.com/UHistory/"
NYFED_RECESSION_URL = "https://www.newyorkfed.org/research/capital_markets/ycfaq"
NYFED_RECESSION_DATA_URL = "https://www.newyorkfed.org/medialibrary/media/research/capital_markets/allmonth.xls"
NUMERCO_API_BASE = "https://pg-app-yoa7d4wnnpyx68zgkxvc6d17cjk19s.scalabl.cloud/1/"
STATCAN_SERIES = {
    "V2062815": {"vector_id": 2062815, "product_id": 14100287},
    "V41690973": {"vector_id": 41690973, "product_id": 18100004},
    "V108785715": {"vector_id": 108785715, "product_id": 18100256},
    "V108785714": {"vector_id": 108785714, "product_id": 18100256},
}
NEWS_SOURCES = [
    {"label": "Reuters — Marchés", "url": "https://www.reuters.com/markets/", "description": "Actions, taux, devises et matières premières."},
    {"label": "Reuters — Économie", "url": "https://www.reuters.com/markets/econ-world/", "description": "Croissance, inflation et banques centrales."},
    {"label": "Banque du Canada — Sommaire quotidien", "url": "https://www.bankofcanada.ca/rates/daily-digest/", "description": "Taux et devises publiés par la Banque du Canada."},
    {"label": "FRED — Indicateurs du tableau", "url": "https://fred.stlouisfed.org/", "description": "Indicateurs macroéconomiques et tendances à surveiller."},
]

class SourceError(RuntimeError):
    """A provider returned unusable data."""

def read_json(path: Path) -> dict | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None

def atomic_write_json(path: Path, payload: dict, *, compact: bool = False) -> None:
    """Never replace a valid file with a partially written JSON document."""
    content = json.dumps(payload, ensure_ascii=False, allow_nan=False,
                         indent=None if compact else 2,
                         separators=(",", ":") if compact else None) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent,
                                         delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(content)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

def fetch_bytes(url: str, *, headers: dict | None = None, data: bytes | None = None) -> bytes:
    request = Request(url, data=data, headers={"User-Agent": "SavyMacroDashboard/3.0",
                      "Accept": "text/csv, application/json, text/html", **(headers or {})})
    for attempt in range(RETRY_ATTEMPTS):
        try:
            with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return response.read()
        except HTTPError as exc:
            if exc.code not in (429, 500, 502, 503, 504) or attempt + 1 == RETRY_ATTEMPTS:
                raise SourceError(f"HTTP {exc.code}") from exc
        except (URLError, TimeoutError, OSError) as exc:
            if attempt + 1 == RETRY_ATTEMPTS:
                raise SourceError(f"Source inaccessible ({type(exc).__name__})") from exc
        time.sleep(2 ** attempt)
    raise SourceError("Source inaccessible")

def fetch_text(url: str, *, headers: dict | None = None, data: bytes | None = None) -> str:
    return fetch_bytes(url, headers=headers, data=data).decode("utf-8-sig")

def parse_recession_rows(rows: list[list], today: date) -> list[list]:
    """NY Fed Rec_prob is indexed by FORECAST month, twelve months ahead.

    Keep the published value, convert fractions to percent, and date each
    estimate by its input month. Never mistake a future target for future data.
    """
    expected = ["Date", "10 Year Treasury Yield", "3 Month Treasury Yield",
                "3 Month Treasury Yield (Bond Equivalent Basis)", "Spread", "Rec_prob", "NBER_Rec"]
    if not rows or rows[0] != expected:
        raise SourceError("Fed de New York : colonnes historiques non reconnues")
    months = {m: i for i, m in enumerate(
        ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), 1)}
    dated = {}
    for row in rows[1:]:
        if len(row) != 7:
            raise SourceError("Fed de New York : ligne historique incomplète")
        if type(row[0]) is date:
            day = row[0].replace(day=1)
        else:
            match = re.fullmatch(r"01-([A-Za-z]{3})-(\d{4})", str(row[0]))
            if not match or match[1] not in months:
                raise SourceError("Fed de New York : mois historique non reconnu")
            day = date(int(match[2]), months[match[1]], 1)
        if day in dated:
            raise SourceError("Fed de New York : mois historique dupliqué")
        dated[day] = row
    output = []
    for target, row in sorted(dated.items()):
        source_day = months_before(target, 12)
        inputs = dated.get(source_day)
        # Only completed input months, backed by the workbook's Treasury data.
        if source_day >= today.replace(day=1) or not inputs:
            continue
        numeric = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)
        if not all(numeric(x) for x in inputs[1:5]):
            continue
        probability = row[5]
        if probability in ("", None):
            continue
        if not numeric(probability) or not 0 <= probability <= 1:
            raise SourceError("Fed de New York : probabilité hors de [0, 1]")
        output.append([source_day.isoformat(), probability * 100])
    if not output:
        raise SourceError("Fed de New York : aucune probabilité publiée exploitable")
    return output

def parse_recession_workbook(content: bytes, today: date) -> list[list]:
    import xlrd
    try:
        workbook = xlrd.open_workbook(file_contents=content)
        sheet = workbook.sheet_by_name("rec_prob")
        rows = [sheet.row_values(i) for i in range(sheet.nrows)]
        # The source now stores month labels as native XLS dates. Decode only
        # date cells; a plain numeric column must not become an inferred date.
        for i, row in enumerate(rows[1:], 1):
            if sheet.cell_type(i, 0) == xlrd.XL_CELL_DATE:
                if row[0] != int(row[0]):
                    raise SourceError("Fed de New York : mois historique non reconnu")
                row[0] = xlrd.xldate_as_datetime(row[0], workbook.datemode).date()
        return parse_recession_rows(rows, today)
    except SourceError:
        raise
    except Exception as exc:
        raise SourceError("Fed de New York : fichier historique XLS invalide") from exc

def parse_observations(text: str, series_id: str, today: date) -> list[list]:
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    columns = reader.fieldnames or []
    date_key = next((key for key in columns if key.lower() in ("date", "observation_date")), None)
    if date_key is None or series_id not in columns:
        raise SourceError(f"{series_id}: colonnes CSV non reconnues")
    by_date = {}
    for row in reader:
        raw_date = (row.get(date_key) or "").strip()
        try:
            observation_date = date.fromisoformat(raw_date)
        except ValueError:
            continue
        if observation_date > today:
            continue
        raw_value = (row.get(series_id) or "").strip()
        value = None
        if raw_value not in ("", ".", "NA"):
            try:
                value = float(raw_value)
            except ValueError:
                continue
            if not math.isfinite(value):
                continue
        by_date[raw_date] = value
    observations = [[day, value] for day, value in sorted(by_date.items())]
    if not any(value is not None for _, value in observations):
        raise SourceError(f"{series_id}: aucune observation numérique valide")
    return observations

def months_before(day: date, count: int) -> date:
    """Match periods by calendar, not by row number when a month is missing."""
    month_index = day.year * 12 + day.month - 1 - count
    return date(month_index // 12, month_index % 12 + 1, 1)

def parse_bank_observations(text: str, series_id: str, today: date) -> list[list]:
    try:
        payload = json.loads(text)
    except ValueError as exc:
        raise SourceError(f"{series_id}: réponse JSON non reconnue") from exc
    if (not isinstance(payload, dict) or not isinstance(payload.get("seriesDetail"), dict)
            or series_id not in payload["seriesDetail"] or not isinstance(payload.get("observations"), list)):
        raise SourceError(f"{series_id}: série Banque du Canada absente")
    # Reuse the CSV validation for ordering, gaps, nonfinite and future values.
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["date", series_id])
    for row in payload["observations"]:
        if not isinstance(row, dict):
            continue
        quote = row.get(series_id)
        writer.writerow([row.get("d", ""), quote.get("v", "") if isinstance(quote, dict) else ""])
    return parse_observations(output.getvalue(), series_id, today)

def source_metadata(definition: dict) -> dict:
    if definition.get("provider") == "new_york_fed":
        return {"source_url": NYFED_RECESSION_URL, "source_label": "Fed de New York",
                "source_data_url": NYFED_RECESSION_DATA_URL}
    if definition.get("provider") == "numerco":
        return {"source_url": NUMERCO_URANIUM_URL, "source_label": "Numerco"}
    if definition.get("provider") == "bank_of_canada":
        return {"source_url": BANK_POLICY_URL, "source_label": "Banque du Canada"}
    if definition.get("provider") == "statistics_canada":
        series = STATCAN_SERIES.get(definition["id"])
        return {"source_url": f"https://www150.statcan.gc.ca/t1/tbl1/fr/tv.action?pid={series['product_id']}01"
                if series else "https://www.statcan.gc.ca/", "source_label": "Statistique Canada"}
    if "quote_symbol" in definition and "source_url" in definition:
        return {"source_url": definition["source_url"], "source_label": "Yahoo Finance"}
    return {"source_url": f"https://fred.stlouisfed.org/series/{definition['id']}", "source_label": "FRED"}

def parse_numerco_observations(text: str, today: date) -> list[list]:
    """Read physical U3O8 spot prices, never the fund's separate implied price."""
    try:
        payload = json.loads(text)
    except ValueError as exc:
        raise SourceError("Numerco : réponse JSON non reconnue") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("result"), list):
        raise SourceError("Numerco : historique spot absent")
    months = {name: i for i, name in enumerate(
        ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), 1)}
    by_date = {}
    for row in payload["result"]:
        if not isinstance(row, dict):
            continue
        match = re.fullmatch(r"(\d{1,2})-([A-Za-z]{3})-(\d{2})", str(row.get("Date", "")))
        raw_value = row.get("SpotPrice")
        if not match or isinstance(raw_value, bool) or raw_value is None:
            continue
        try:
            day = date(2000 + int(match[3]), months[match[2]], int(match[1]))
            value = float(raw_value)
        except (KeyError, ValueError, TypeError, OverflowError):
            continue
        if day <= today and math.isfinite(value) and value > 0:
            by_date[day.isoformat()] = value
    if not by_date:
        raise SourceError("Numerco : aucune observation spot valide")
    return [[day, value] for day, value in sorted(by_date.items())]

def fetch_numerco_observations(today: date) -> list[list]:
    # Reproduce the public history page's read-only download. These are its
    # published browser SDK identifiers; no account or private API key is used.
    page = fetch_text(NUMERCO_URANIUM_URL)
    if "/.well-known/sgcaptcha/" in page:
        raise SourceError("Numerco : accès public temporairement bloqué par une vérification automatisée; historique conservé")
    server = re.search(r'Parse\.serverURL\s*=\s*[\'"]([^\'"]+)[\'"]', page)
    identifiers = re.search(r'Parse\.initialize\(\s*[\'"]([^\'"]+)[\'"]\s*,\s*[\'"]([^\'"]+)[\'"]\s*\)', page)
    if not server or server[1] != NUMERCO_API_BASE or not identifiers:
        raise SourceError("Numerco : configuration du téléchargement public modifiée")
    text = fetch_text(NUMERCO_API_BASE + "functions/retrieveAllObjects", headers={
        "Content-Type": "application/json", "X-Parse-Application-Id": identifiers[1],
        "X-Parse-Javascript-Key": identifiers[2],
    }, data=json.dumps({"object_type": "UHistory", "only_objectId": False}).encode("utf-8"))
    return parse_numerco_observations(text, today)

def parse_canada_labour_observations(text: str, today: date) -> list[list]:
    """Read the seasonally adjusted unemployment rate, ages 15+, both sexes."""
    return parse_statcan_observations(text, "V2062815", today)

def parse_statcan_observations(text: str, series_id: str, today: date) -> list[list]:
    """Validate a registered monthly vector without confusing release and reference dates."""
    specification = STATCAN_SERIES.get(series_id)
    if specification is None:
        raise SourceError("Série Statistique Canada non prise en charge")
    try:
        payload = json.loads(text)
    except ValueError as exc:
        raise SourceError("Statistique Canada : réponse JSON non reconnue") from exc
    if not isinstance(payload, list):
        raise SourceError("Statistique Canada : série absente")
    vector = next((entry.get("object") for entry in payload
                   if isinstance(entry, dict) and entry.get("status") == "SUCCESS"
                   and isinstance(entry.get("object"), dict)
                   and entry["object"].get("vectorId") == specification["vector_id"]), None)
    if (not vector or vector.get("productId") != specification["product_id"]
            or vector.get("responseStatusCode") != 0
            or not isinstance(vector.get("vectorDataPoint"), list)):
        raise SourceError("Statistique Canada : vecteur non reconnu")
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["date", series_id])
    for row in vector["vectorDataPoint"]:
        if (not isinstance(row, dict) or row.get("frequencyCode") != 6
                or row.get("scalarFactorCode") != 0 or row.get("securityLevelCode") != 0):
            continue
        value = row.get("value")
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or not math.isfinite(value)):
            continue
        if series_id == "V2062815" and not 0 <= value <= 100:
            continue
        if series_id == "V41690973" and value <= 0:
            continue
        writer.writerow([row.get("refPer", ""), value])
    return parse_observations(output.getvalue(), series_id, today)

def transform_observations(observations: list[list], transform: str) -> list[list]:
    if transform == "none":
        return observations
    if transform not in ("yoy", "qoq_annualized", "mom_change"):
        raise ValueError(f"Transformation inconnue: {transform}")
    lookup = dict(observations)
    result = []
    for day, current in observations:
        lag = 12 if transform == "yoy" else 3 if transform == "qoq_annualized" else 1
        previous = lookup.get(months_before(date.fromisoformat(day), lag).isoformat())
        value = None
        if current is not None and previous is not None:
            if transform == "mom_change":
                value = current - previous
            elif previous > 0 and current >= 0:
                ratio = current / previous
                value = (ratio ** (4 if transform == "qoq_annualized" else 1) - 1) * 100
        result.append([day, round(value, 6) if value is not None and math.isfinite(value) else None])
    return result

def summarize(definition: dict, history: list[list], now: datetime) -> dict:
    valid = [(day, value) for day, value in history if value is not None and math.isfinite(value)]
    if not valid:
        raise SourceError(f"{definition['id']}: historique inexploitable")
    day, value = valid[-1]
    previous_day, previous_value = valid[-2] if len(valid) > 1 else (None, None)
    return {
        **definition,
        **source_metadata(definition),
        "date": day,
        "value": value,
        "previous_date": previous_day,
        "previous_value": previous_value,
        "change": round(value - previous_value, 6) if previous_value is not None else None,
        "history": history,
        "fetch_status": "fresh",
        "last_successful_fetch": now.isoformat(),
    }

def fetch_series(definition: dict, now: datetime) -> dict:
    today = now.date()
    # An extra year is required for year-over-year transformations at the start.
    start = date(today.year - HISTORY_YEARS - 1, 1, 1)
    if definition.get("provider") == "new_york_fed":
        if definition["id"] != "NYFEDRECPROB" or definition.get("transform", "none") != "none":
            raise SourceError("Série Fed de New York non prise en charge")
        observations = parse_recession_workbook(fetch_bytes(NYFED_RECESSION_DATA_URL), today)
    elif definition.get("provider") == "numerco":
        if definition["id"] != "URANIUMSPOT" or definition.get("transform", "none") != "none":
            raise SourceError("Série Numerco non prise en charge")
        observations = fetch_numerco_observations(today)
    elif definition.get("provider", "fred") == "bank_of_canada":
        if definition["id"] != "V39079":
            raise SourceError("Série Banque du Canada non prise en charge")
        params = urlencode({"start_date": start.isoformat(), "end_date": today.isoformat()})
        text = fetch_text(f"https://www.bankofcanada.ca/valet/observations/{definition['id']}/json?{params}")
        observations = parse_bank_observations(text, definition["id"], today)
    elif definition.get("provider") == "statistics_canada":
        specification = STATCAN_SERIES.get(definition["id"])
        if not specification or definition.get("vector_id") != specification["vector_id"]:
            raise SourceError("Série Statistique Canada non prise en charge")
        params = urlencode({"vectorIds": definition["vector_id"], "startRefPeriod": start.isoformat(),
                            "endReferencePeriod": today.isoformat()})
        text = fetch_text(f"https://www150.statcan.gc.ca/t1/wds/rest/getDataFromVectorByReferencePeriodRange?{params}")
        observations = parse_statcan_observations(text, definition["id"], today)
    elif definition.get("provider", "fred") == "fred":
        params = urlencode({"id": definition["id"], "cosd": start.isoformat(), "coed": today.isoformat()})
        text = fetch_text(f"https://fred.stlouisfed.org/graph/fredgraph.csv?{params}")
        observations = parse_observations(text, definition["id"], today)
    else:
        raise SourceError("Fournisseur non pris en charge")
    history = transform_observations(observations, definition.get("transform", "none"))
    cutoff = months_before(today.replace(day=1), HISTORY_YEARS * 12).isoformat()
    return summarize(definition, [point for point in history if point[0] >= cutoff], now)

def usable_previous(point: dict | None, definition: dict, today: date) -> bool:
    if not isinstance(point, dict) or point.get("transform", "none") != definition.get("transform", "none"):
        return False
    if point.get("provider", "fred") != definition.get("provider", "fred"):
        return False
    if any(point.get(key) != definition[key] for key in ("quote_symbol", "currency", "vector_id") if key in definition):
        return False
    value = point.get("value")
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        return False
    try:
        return date.fromisoformat(point.get("date", "")) <= today
    except (ValueError, TypeError):
        return False

def collect_sources(definitions: list[dict], previous: dict | None, now: datetime, *, fetcher=None) -> dict:
    previous_points = {point["id"]: point for point in (previous or {}).get("series", [])}
    results = {}
    errors = []
    with ThreadPoolExecutor(max_workers=5) as executor:
        jobs = {executor.submit(fetcher or fetch_series, definition, now): definition for definition in definitions}
        for job in as_completed(jobs):
            definition = jobs[job]
            series_id = definition["id"]
            try:
                results[series_id] = job.result()
            except Exception as exc:
                # One provider failure must not discard other successful series.
                message = str(exc)[:200]
                errors.append({"id": series_id, "message": message})
                cached = previous_points.get(series_id)
                if usable_previous(cached, definition, now.date()):
                    results[series_id] = {**cached, **definition, **source_metadata(definition), "fetch_status": "cached", "error": message}
                else:
                    results[series_id] = {**definition, **source_metadata(definition),
                                          "value": None, "date": None, "previous_value": None, "previous_date": None,
                                          "change": None, "history": [], "fetch_status": "unavailable", "error": message}
    points = [results[definition["id"]] for definition in definitions]
    fresh = sum(point["fetch_status"] == "fresh" for point in points)
    available = sum(point.get("value") is not None for point in points)
    if not available:
        raise SourceError("Toutes les sources ont échoué; aucun fichier valide à remplacer.")
    status = "fresh_data" if fresh == len(points) else "partial_data" if fresh else "stale_data_kept"
    return {
        "schema_version": 2,
        "generated_at": now.isoformat(),
        "last_successful_update": now.isoformat() if not errors else (previous or {}).get("last_successful_update"),
        "update_status": status,
        "data_provider": " / ".join(["FRED"] + [label for provider, label in
            (("bank_of_canada", "Banque du Canada"), ("statistics_canada", "Statistique Canada"), ("numerco", "Numerco"), ("new_york_fed", "Fed de New York"))
            if any(d.get("provider") == provider for d in definitions)]),
        "coverage": {"total": len(points), "fresh": fresh, "cached": available - fresh, "unavailable": len(points) - available},
        "errors": sorted(errors, key=lambda error: error["id"]),
        "series": points,
    }

def describe_point(point: dict) -> str:
    decimals = point.get("decimals", 2)
    level = f"{point['value']:.{decimals}f}".replace(".", ",")
    return f"{point['title']} : {level} {point.get('unit', '')} (période : {point['date']})"

def build_paragraph(points: dict[str, dict]) -> str:
    included = [describe_point(points[series_id]) for series_id in BRIEFING_IDS
                if series_id in points and points[series_id].get("value") is not None]
    return "Dernières observations publiées — " + "; ".join(included) + "." if included else "Aucune observation disponible."

def build_briefing(dataset: dict) -> dict:
    points = {point["id"]: point for point in dataset["series"]}
    return {
        **{key: dataset[key] for key in ("schema_version", "generated_at", "last_successful_update", "update_status", "coverage", "data_provider")},
        "briefing_paragraph": build_paragraph(points),
        "news_digest_note": "Veille complémentaire. Les données suivent le calendrier de publication de chaque source.",
        "news_sources": NEWS_SOURCES,
        "series_snapshot": [{key: point.get(key) for key in ("id", "title", "date", "value", "previous_value", "previous_date", "unit", "fetch_status")}
                            for point in dataset["series"] if point["id"] in BRIEFING_IDS],
    }

def migrate_previous(definitions: list[dict], legacy: dict | None) -> dict | None:
    """Use authentic existing snapshots on first upgrade; never invent history."""
    if not legacy:
        return None
    points = {point["id"]: point for point in legacy.get("series_snapshot", [])}
    migrated = []
    for definition in definitions:
        point = points.get(definition["id"])
        if not point or definition.get("transform", "none") != "none":
            continue
        migrated.append({**definition, **point, "title": definition["title"], "unit": definition["unit"],
                         "history": [[point["date"], point["value"]]], "change": None,
                         "last_successful_fetch": legacy.get("last_successful_update"), "fetch_status": "cached"})
    return {"series": migrated, "last_successful_update": legacy.get("last_successful_update")}

def retain_verified_on_unchanged_observations(previous: dict | None, candidate: dict) -> dict:
    """Retain verified evidence when an unchanged collection only partially succeeds."""
    if not previous or previous.get("schema_version") != candidate.get("schema_version"):
        return candidate
    try:
        elapsed = datetime.fromisoformat(candidate["generated_at"]) - datetime.fromisoformat(previous["generated_at"])
        if not timedelta(0) <= elapsed <= timedelta(days=3):
            return candidate
    except (KeyError, ValueError, TypeError):
        return candidate
    fields = ("date", "value", "previous_date", "previous_value", "unit", "transform", "provider", "history")
    def observations(snapshot):
        return {p["id"]: tuple(p.get(field) for field in fields) for p in snapshot["series"]}
    # Actual new observations, historical revisions, or new series still publish normally.
    if observations(previous) != observations(candidate):
        return candidate
    old = {p["id"]: p for p in previous["series"]}
    def recent(point):
        if point.get("fetch_status") != "fresh":
            return False
        try:
            verified = datetime.fromisoformat(point["last_successful_fetch"])
            return timedelta(0) <= datetime.fromisoformat(candidate["generated_at"]) - verified <= timedelta(days=3)
        except (KeyError, ValueError, TypeError):
            return False
    downgraded = {p["id"] for p in candidate["series"] if p.get("fetch_status") != "fresh"
                  and old[p["id"]].get("fetch_status") == "fresh"}
    retained = {sid for sid in downgraded if recent(old[sid])}
    if not retained:
        return candidate
    # Leave original per-series timestamps intact. Failed rechecks are logged,
    # not relabelled as successful, and successful new verifications are retained.
    improved = any(p.get("fetch_status") == "fresh" and old[p["id"]].get("fetch_status") != "fresh"
                   for p in candidate["series"])
    if not improved and retained == downgraded:
        return previous
    points = [old[p["id"]] if p["id"] in retained else p for p in candidate["series"]]
    counts = {status: sum(p.get("fetch_status") == status for p in points)
              for status in ("fresh", "cached", "unavailable")}
    return {**candidate, "series": points, "coverage": {"total": len(points), **counts},
            "update_status": "fresh_data" if counts["fresh"] == len(points) else "partial_data" if counts["fresh"] else "stale_data_kept",
            "errors": [e for e in candidate["errors"] if e["id"] not in retained]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "data")
    args = parser.parse_args()
    config = read_json(ROOT / "data/series.json")
    if not config or not config.get("series"):
        raise SourceError("Configuration des indicateurs absente")
    definitions = config["series"]
    previous = read_json(args.output_dir / "macro-data.json")
    if previous is None:
        legacy = read_json(args.output_dir / "macro-briefing.json") or read_json(args.output_dir / "daily-briefing.json")
        previous = migrate_previous(definitions, legacy)
    dataset = collect_sources(definitions, previous, datetime.now(timezone.utc))
    if any(p["id"] in ["DGS10", "DFII10", "T10Y2Y", "T10Y3M", "V39079"] for p in dataset["series"]):
        try:
            from scripts.refresh_interest_rates import enrich
        except ModuleNotFoundError:
            from refresh_interest_rates import enrich
        dataset = enrich(dataset, datetime.now(timezone.utc), fetch_text, previous)
    result = retain_verified_on_unchanged_observations(previous, dataset)
    if result is not dataset:
        print("::warning::Tentative partielle sans nouvelle observation; vérifications antérieures conservées.")
    briefing = build_briefing(result)
    # Validate both documents before replacing either previous file.
    json.dumps(result, allow_nan=False)
    json.dumps(briefing, allow_nan=False)
    if result is not previous:
        atomic_write_json(args.output_dir / "macro-data.json", result, compact=True)
        # News is maintained separately; an observation refresh must never overwrite it.
        atomic_write_json(args.output_dir / "macro-briefing.json", briefing)
    print(f"Collecte : {dataset['coverage']}; statut : {dataset['update_status']}")
    for error in dataset["errors"]:
        print(f"::warning::{error['id']}: {error['message']}")
    for source, message in dataset.get("interest_rate_check", {}).get("errors", {}).items():
        print(f"::warning::Interest-rate publication {source}: {message}")

if __name__ == "__main__":
    main()



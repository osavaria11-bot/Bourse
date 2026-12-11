(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SavyPortalUtils = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const PAGES = {
    accueil: {label: "Accueil", tabs: {overview: "Vue d’ensemble", news: "Actualités & audio", balados: "Balados"}},
    marches: {label: "Marchés", tabs: {indices: "Indices", economy: "Économie", rates: "Taux & décisions", breadth: "Participation SMA", resources: "Ressources"}},
    portefeuilles: {label: "Portefeuilles", tabs: {overview: "Vue d’ensemble", positions: "Positions", allocations: "Allocations", performance: "Performance & risque", earnings: "Résultats", transactions: "Transactions", analysis: "Analyse"}},
    recherche: {label: "Recherche", tabs: {latest: "Recherche & suivi", archives: "Archives", forward: "Valorisation forward"}},
    immobilier: {label: "Immobilier", tabs: {latest: "Dernier briefing", archives: "Archives"}},
    polymarket: {label: "Polymarket", tabs: {overview: "Marchés suivis"}},
    analyses: {label: "Analyse FNB", tabs: {overview: "Les 11 portefeuilles"}},
    "strategie-f": {label: "Stratégie K-H4", tabs: {overview: "Signal et règles"}},
    dashboard: {label: "Dashboard complet", navLabel: "Dashboard", tabs: {overview: "Tous les blocs"}},
  };
  const ALIASES = {portfolio: ["portefeuilles", "overview"], indicators: ["marches", "economy"], yieldCurves: ["marches", "rates"],
    weeklyReports: ["recherche", "latest"], fearGreed: ["accueil", "overview"], briefingCard: ["accueil", "news"]};
  function route(hash = "") {
    const value = hash.replace(/^#/, ""), params = new URLSearchParams(value);
    const alias = Object.hasOwn(ALIASES, value) ? ALIASES[value] : null;
    let page = alias?.[0] || params.get("view") || (Object.hasOwn(PAGES, value) ? value : null);
    if (!page && ["portfolio-key", "positions", "portfolio"].some(key => params.has(key))) page = "portefeuilles";
    if (page === "strategie-k") page = "strategie-f";
    if (!Object.hasOwn(PAGES, page)) page = "accueil";
    const requested = alias?.[1] || params.get("tab");
    if (page === "analyses" && ["strategie-f", "strategie-k"].includes(requested)) return {page: "strategie-f", tab: "overview"};
    const tabs = PAGES[page].tabs;
    return {page, tab: Object.hasOwn(tabs, requested) ? requested : Object.keys(tabs)[0]};
  }
  function address(currentURL, page, tab) {
    const url = new URL(currentURL), before = new URLSearchParams(url.hash.slice(1)), next = new URLSearchParams();
    for (const key of ["portfolio-key", "portfolio", "positions"]) if (before.get(key)) next.set(key, before.get(key));
    const selected = route("view=" + page + "&tab=" + tab);
    next.set("view", selected.page); next.set("tab", selected.tab);
    url.hash = next.toString(); return url.href;
  }
  // Refreshing a personal link must never reset the active page or expose its key in a query string.
  function preserveRoute(personalURL, currentURL) {
    const selected = route(new URL(currentURL).hash);
    return address(personalURL, selected.page, selected.tab);
  }
  function archiveEntries(payload, kind) {
    if (payload?.schema_version !== 1 || !Array.isArray(payload.documents)) return [];
    const folder = kind === "real_estate" ? "real-estate" : kind === "stocks" ? "stocks" : null;
    if (!folder) return [];
    const seen = new Set();
    return payload.documents.filter(row => {
      if (!row || row.kind !== kind || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          row.path !== "reports/" + folder + "/" + row.date + ".pdf" || seen.has(row.path)) return false;
      const date = new Date(row.date + "T00:00:00Z");
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== row.date) return false;
      seen.add(row.path); return true;
    }).sort((a, b) => b.date.localeCompare(a.date));
  }
  // This data is published independently; reject an incomplete update rather than leaving a misleading partial list.
  function podcastBriefings(payload) {
    function publicLink(value) {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
      } catch {return false;}
    }
    const hasText = value => typeof value === "string" && value.trim() !== "";
    const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
    const validTime = value => typeof value === "string" && timestamp.test(value) && Number.isFinite(Date.parse(value));
    const validDate = value => {
      if (typeof value !== "string") return false;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const date = new Date(value + "T00:00:00Z");
        return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
      }
      return validTime(value);
    };
    const validEpisode = episode => episode === null || (!!episode && hasText(episode.title) && validDate(episode.published_date) &&
      publicLink(episode.url) && publicLink(episode.source_url) &&
      ["transcript", "excerpts", "notes", "headlines"].includes(episode.source_kind) &&
      Array.isArray(episode.summary) && episode.summary.length > 0 && episode.summary.every(hasText));
    if (payload?.schema_version !== 1 || !validTime(payload.checked_at) || !Array.isArray(payload.shows) || ![6, 7, 8].includes(payload.shows.length)) return null;
    const seen = new Set();
    for (const show of payload.shows) {
      if (!show || !hasText(show.id) || seen.has(show.id) || !hasText(show.name) || !publicLink(show.show_url) ||
          !["new", "unchanged", "unavailable"].includes(show.status)) return null;
      seen.add(show.id);
      if (!validEpisode(show.episode)) return null;
      if (Object.hasOwn(show, "weekend_editions")) {
        const entries = show.weekend_editions;
        if (show.id !== "bloomberg-this-weekend" || !entries || typeof entries !== "object" || Array.isArray(entries) ||
            !validEpisode(entries.saturday) || !validEpisode(entries.sunday)) return null;
      }
    }
    if (payload.shows.length >= 7 && payload.shows[6].id !== "all-in") return null;
    if (payload.shows.length === 8 && payload.shows[7].id !== "bloomberg-daybreak-us") return null;
    return payload;
  }
  return {PAGES, route, address, preserveRoute, archiveEntries, podcastBriefings};
});

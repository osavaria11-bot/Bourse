(() => {
  "use strict";
  const W = window.WeeklyReportsUtils, U = window.MacroUtils, host = document.getElementById("weeklyReportsGrid");
  if (!host) return;
  const KEY = "savy:weekly-reports:v1";
  let data = null, pending = null, copy = false, performance = null, performanceCopy = false;
  function el(tag, className, content) {
    const node = document.createElement(tag); if (className) node.className = className;
    if (content !== undefined) node.textContent = content; return node;
  }
  function render() {
    renderPerformance();
    host.replaceChildren();
    const propertyHost = document.getElementById("propertyReportsGrid"); propertyHost?.replaceChildren();
    for (const kind of W.KINDS) {
      const target = kind === "real_estate" && propertyHost ? propertyHost : host;
      const report = data?.reports[kind], card = el("article", "weekly-report card"); card.dataset.reportKind = kind;
      const label = kind === "real_estate" ? "IMMOBILIER · CANADA, QUÉBEC ET MONTÉRÉGIE" : "ACTIONS · RECHERCHE FINVIZ À 24 MOIS";
      card.append(el("p", "eyebrow", label), el("h3", "", report?.title || (kind === "real_estate" ? "Débriefing immobilier" : "Top 5 du screener Finviz")));
      if (!report) {card.append(el("p", "meta", "L’édition est indisponible pour le moment.")); target.append(card); continue;}
      const date = el("time", "meta weekly-report-date", "Édition du " + U.observationLabel(report.edition_date)); date.dateTime = report.edition_date;
      card.append(date, el("p", "weekly-report-summary", report.summary));
      if (report.highlights.length) {
        const list = el("ul", "weekly-report-highlights"); for (const item of report.highlights) list.append(el("li", "", item)); card.append(list);
      }
      if (kind === "real_estate" && report.opportunities.length) {
        card.append(el("h4", "weekly-report-subtitle", "Pistes étudiées dans l’édition"));
        const list = el("ul", "weekly-opportunities");
        for (const row of report.opportunities) {
          const item = el("li"); item.append(el("strong", "", row.address), el("span", "meta", row.city), el("p", "", row.detail)); list.append(item);
        }
        card.append(list);
      }
      if (kind === "stocks") {
        const count = report.stocks.length;
        const screen = report.universe_snapshot;
        const total = screen?.complete === true && Array.isArray(screen.tickers) && screen.total_count === screen.tickers.length
          ? screen.total_count : null;
        const displayed = count === 1 ? "1 titre affiché" : count + " titres affichés";
        const scope = total > count ? " sur " + total + " admissibles" : " au classement";
        card.append(el("p", "meta weekly-report-count", count ? displayed + scope : "Aucun titre au classement dans cette édition"));
        const list = el("ol", "weekly-stock-list");
        for (const row of report.stocks) {
          const item = el("li", "weekly-stock"); item.dataset.ticker = row.ticker;
          const head = el("div", "weekly-stock-heading"), identity = el("div");
          identity.append(el("span", "weekly-stock-rank", String(row.rank).padStart(2, "0")), el("strong", "", row.ticker + " · " + row.company));
          const badges = el("div", "weekly-stock-badges"); badges.append(el("span", "weekly-stock-rating", row.rating === null ? "N/D" : U.formatNumber(row.rating, 1) + " / 5"));
          if (row.decision) badges.append(el("span", "weekly-stock-decision", row.decision));
          head.append(identity, badges);
          const details = el("details", "weekly-stock-details"); details.append(el("summary", "", "Scénario & risque"), el("p", "weekly-stock-central", row.central_label), el("p", "meta", "Risque : " + row.risk));
          item.append(head, el("p", "", row.summary), details); list.append(item);
        }
        card.append(list, el("p", "meta weekly-report-method", report.method_note));
      }
      const footer = el("div", "weekly-report-document");
      if (report.document_scope === "summary") footer.append(el("p", "meta", "Document : synthèse de l’édition."));
      const link = el("a", "button", report.document.label + " ↗"); link.href = report.document.path; link.target = "_blank"; link.rel = "noopener noreferrer";
      footer.append(link, el("span", "meta", "PDF · " + report.document.pages + " pages · " + Math.ceil(report.document.size_bytes / 1024) + " Ko"));
      card.append(footer); target.append(card);
    }
    document.getElementById("weeklyReportsStatus").textContent = W.KINDS.some(kind => data?.reports[kind]) ?
      (copy ? "Dernières éditions conservées sur cet appareil." : "Dernières éditions publiées · documents à ouvrir au bas de chaque résumé.") : "Les rapports sont indisponibles pour le moment.";
    const status = document.getElementById("propertyReportsStatus");
    if (status) status.textContent = data?.reports.real_estate ? (copy ? "Dernière édition conservée sur cet appareil." : "Dernière édition publiée · document disponible ci-dessous.") : "Le briefing immobilier est indisponible pour le moment.";
    window.SavyPortal?.homeReports(data, copy);
  }
  function renderPerformance() {
    const target = document.getElementById("researchPerformance"); if (!target) return;
    target.replaceChildren(el("h3", "", "Suivi simulé Finviz"));
    if (!performance) {target.append(el("p", "meta", "Suivi indisponible · aucun rendement estimé ou remis à zéro.")); return;}
    const time = el("time", "meta", "Clôture du " + U.observationLabel(performance.as_of)); time.dateTime = performance.as_of;
    target.append(time, el("p", "meta", "Période : " + U.observationLabel(performance.period_start) + " → " + U.observationLabel(performance.as_of) + " · cumul depuis le " + U.observationLabel(performance.launch_date) + "."));
    if (performanceCopy) target.append(el("p", "meta", "Dernier relevé vérifié conservé · actualisation indisponible ou historique incompatible."));
    const wrap = el("div", "research-performance-table"), table = el("table"), head = el("thead"), headings = el("tr");
    wrap.tabIndex = 0; wrap.setAttribute("aria-label", "Valeurs et rendements simulés en dollars américains");
    for (const label of ["Portefeuille", "Valeur USD", "Période", "Cumul", "Écart / SPY¹"]) {const th = el("th", "", label); th.scope = "col"; headings.append(th);}
    head.append(headings); table.append(head); const body = el("tbody");
    const percent = v => v === null ? "—" : U.formatNumber(v * 100, 2) + " %", money = v => U.formatNumber(v, 2) + " $";
    const labels = {top5:"Top 5", rank_6_20:"Top 6-20", others:"Autres", spy:"SPY"};
    const rows = new Map(W.performanceRows(performance).map(row => [row.id, row]));
    for (const [id, name] of Object.entries(labels)) {
      const row = rows.get(id);
      if (!row) continue;
      const tr = el("tr"); tr.dataset.simulation = id;
      const th = el("th", "", name); th.scope = "row"; tr.append(th);
      for (const value of [money(row.value) + (row.pending ? " (départ prévu)" : ""), percent(row.period), percent(row.total), row.id === "spy" || row.gap_total === null ? "—" : U.formatNumber(row.gap_total * 100, 2) + " pts"]) tr.append(el("td", "", value));
      body.append(tr);
    }
    table.append(body); wrap.append(table); target.append(wrap, el("p", "meta", "¹ Écart de rendement cumulé en points de pourcentage, aux mêmes dates et hors dividendes."));
    if (performance.rank_6_20) {
      const start = U.observationLabel(performance.rank_6_20.launch_date);
      target.append(el("p", "meta", "Rangs 6 à 20 : départ à la clôture du " + start + ". Cumul et écart à SPY calculés depuis cette date; pas de rendement pour une période qui commence avant le départ."));
    }
    const method = el("details", "portal-method"); method.append(el("summary", "", "Méthode et continuité"), el("p", "meta", performance.method_note)); target.append(method);
    if (performance.previous_series) {
      const prior = performance.previous_series;
      const archive = el("details", "portal-method");
      const list = el("ul");
      for (const row of W.performanceRows(prior)) {
        list.append(el("li", "", labels[row.id] + " · " + money(row.value) + " · " + percent(row.total)));
      }
      archive.append(el("summary", "", "Série précédente · clôture du " + U.observationLabel(prior.as_of)), list);
      target.append(archive);
    }
  }
  try {data = W.normalize(JSON.parse(localStorage.getItem(KEY))); copy = true; render();} catch { /* Read the published editions. */ }
  try {performance = W.normalizePerformance(JSON.parse(localStorage.getItem(KEY + ":performance"))); performanceCopy = true; renderPerformance();} catch { /* No invented performance without a validated snapshot. */ }
  async function refresh() {
    if (pending) return pending;
    pending = (async () => {
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 12000);
      const performanceRequest = (async () => {
        try {
          const response = await fetch("data/research-performance.json?v=" + Date.now(), {cache:"no-store", signal:controller.signal});
          if (!response.ok) throw new Error("Suivi indisponible");
          const next = W.normalizePerformance(await response.json()); W.continuePerformance(performance, next);
          performance = next; performanceCopy = false;
          try {localStorage.setItem(KEY + ":performance", JSON.stringify(performance));} catch { /* Session only. */ }
        } catch {performanceCopy = true;}
      })();
      try {
        const response = await fetch("data/weekly-reports.json?v=" + Date.now(), {cache: "no-store", signal: controller.signal});
        if (!response.ok) throw new Error("Rapports indisponibles");
        const next = W.normalize(await response.json()); copy = false;
        if (data && U.parseTimestamp(next.generated_at) < U.parseTimestamp(data.generated_at)) {copy = true; return;}
        for (const kind of W.KINDS) if (data?.reports[kind] && (!next.reports[kind] || next.reports[kind].edition_date < data.reports[kind].edition_date)) {
          next.reports[kind] = data.reports[kind]; copy = true;
        }
        data = next;
        try {localStorage.setItem(KEY, JSON.stringify(data));} catch { /* Keep this session usable. */ }
      } catch {copy = true;}
      finally {await performanceRequest; clearTimeout(timeout); render();}
    })();
    try {await pending;} finally {pending = null;}
  }
  document.getElementById("refreshButton").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", () => {if (document.visibilityState === "visible") refresh();});
  refresh();
})();


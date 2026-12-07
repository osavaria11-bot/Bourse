(() => {
  "use strict";
  const R = window.SavyPortalUtils, U = window.MacroUtils, $ = selector => document.querySelector(selector);
  const main = $("main"), pages = new Map(), panels = new Map();
  let active = R.route(location.hash), marketId = "SPX", allMarkets = false;
  let expanded = null, marketData = null;
  const icons = {
    accueil: '<path d="m3 10 9-7 9 7v11h-6v-8H9v8H3z"/>',
    marches: '<path d="M3 3v18h18M6 16l5-6 4 3 6-9"/>',
    portefeuilles: '<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 12h18M10 12v3h4v-3"/>',
    recherche: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 10h6M10 7v6"/>',
    immobilier: '<path d="M4 21V7l8-4v18M12 10h8v11M7 8v2m0 3v2m0 3v2m9-7v2m0 3v2M2 21h20"/>',
    polymarket: '<path d="M4 20V10h4v10m4 0V4h4v16m4 0v-7M2 20h20"/>',
    analyses: '<path d="M3 3v18h18"/><circle cx="8" cy="15" r="2"/><circle cx="13" cy="9" r="2"/><circle cx="19" cy="5" r="2"/>',
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  };
  function el(tag, className, text) {const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;}
  function link(label, page, tab, className = "portal-link") {
    const node = el("a", className, label); node.href = "#view=" + page + "&tab=" + (tab || Object.keys(R.PAGES[page].tabs)[0]); return node;
  }
  function move(selector, target) {const node = $(selector); if (node) target.append(node); return node;}
  function pane(page, tab) {return panels.get(page + "/" + tab);}
  function method(node, title = "Sources & méthode") {
    if (!node) return;
    const details = el("details", "portal-method"), summary = el("summary", "", title);
    node.before(details); details.append(summary, node); return details;
  }

  document.body.classList.add("savy-portal");
  const header = $(".page-header"); document.body.prepend(header);
  $(".brand .eyebrow").textContent = "Dans la tête d’Olivier Savaria";
  $(".header-actions a[href='#portfolio']").remove();
  const nav = el("nav", "portal-nav"); nav.setAttribute("aria-label", "Navigation principale");
  const mobileLabels = {portefeuilles: "Portef.", recherche: "Rech.", immobilier: "Immo.", polymarket: "Polym.", analyses: "FNB", dashboard: "Tout"};
  for (const [id, config] of Object.entries(R.PAGES)) {
    const item = link("", id); item.dataset.page = id;
    const icon = el("span", "nav-icon"); icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + icons[id] + '</svg>';
    item.setAttribute("aria-label", config.label); item.title = config.label;
    item.append(icon, el("span", "nav-label", config.navLabel || config.label), el("span", "nav-label-mobile", mobileLabels[id] || config.label)); nav.append(item);
  }
  header.insertBefore(nav, $(".header-actions"));
  const utilityBar = el("div", "portal-utility-bar"); utilityBar.append($(".header-actions")); main.prepend(utilityBar);
  $(".intro-line").remove();
  for (const [id, config] of Object.entries(R.PAGES)) {
    const page = el("section", "portal-page"); page.id = "page-" + id; page.dataset.page = id;
    page.setAttribute("aria-label", config.label); page.hidden = true;
    const subnav = el("nav", "portal-tabs"); subnav.setAttribute("aria-label", config.label + " · rubriques");
    for (const [key, label] of Object.entries(config.tabs)) {
      const item = link(label, id, key); item.dataset.tab = key; subnav.append(item);
      const panel = el("div", "portal-panel"); panel.id = "panel-" + id + "-" + key; panel.hidden = true;
      panels.set(id + "/" + key, panel); page.append(panel);
    }
    if (Object.keys(config.tabs).length > 1) page.prepend(subnav);
    pages.set(id, page); main.append(page);
  }
  const home = pane("accueil", "overview");
  const heading = el("div", "portal-home-heading"), headingText = el("div");
  headingText.append(el("p", "eyebrow", "Le point sur les marchés"), el("h2", "", "L’essentiel, en perspective."));
  const today = el("time", "meta", new Intl.DateTimeFormat("fr-CA", {timeZone: "America/Toronto", weekday: "long", day: "numeric", month: "long", year: "numeric"}).format(new Date()));
  heading.append(headingText, today); home.append(heading); move("#updated", home);
  const ticker = el("div", "portal-ticker"); ticker.id = "homeMarkets"; ticker.setAttribute("aria-label", "Dernières cotations des grands marchés");
  ticker.append(el("p", "meta", "Chargement des marchés…")); home.append(ticker);
  const editorial = el("div", "portal-editorial"), news = el("section", "portal-news");
  const newsHead = el("div", "portal-section-heading"); newsHead.append(el("h3", "", "À la une"), link("Lire / écouter ↗", "accueil", "news"));
  news.append(newsHead); const newsDate = el("p", "meta"); newsDate.id = "homeNewsDate"; news.append(newsDate);
  const newsList = el("div", "portal-headlines"); newsList.id = "homeNews"; newsList.append(el("p", "meta", "Chargement de l’édition…")); news.append(newsList);
  editorial.append(news); const right = el("div", "portal-editorial-side"); editorial.append(right); home.append(editorial);
  move("#fearGreed", right);
  const latest = el("section", "portal-latest"); latest.setAttribute("aria-label", "Dernières analyses");
  latest.append(el("h3", "", "Vos rendez-vous")); const latestGrid = el("div", "portal-latest-grid"); latestGrid.id = "homeReports";
  latestGrid.append(link("Sélection Finviz ↗", "recherche"), link("Briefing immobilier ↗", "immobilier")); latest.append(latestGrid); right.append(latest);
  const macroHeading = el("div", "portal-section-heading"); macroHeading.append(el("h3", "", "Repères économiques"), link("Tous les indicateurs ↗", "marches", "economy")); home.append(macroHeading);
  move("#kpis", home);

  // Move the original, live components. Their IDs, data and event handlers remain intact.
  move(".market-section", pane("marches", "indices"));
  move("#briefingCard", pane("accueil", "news"));

  const podcastPanel = pane("accueil", "balados"), podcastIntro = el("div", "portal-balados-intro");
  const podcastHeading = el("h2", "", "Balados"), podcastStatus = el("p", "meta", "Chargement des balados…");
  podcastHeading.id = "podcastTitle"; podcastPanel.setAttribute("aria-labelledby", podcastHeading.id);
  podcastStatus.setAttribute("role", "status");
  const podcastList = el("div", "portal-balados-list"); podcastList.id = "podcastRows";
  podcastIntro.append(podcastHeading, el("p", "meta", "Vérification quotidienne à 8 h, heure du Québec."), podcastStatus);
  podcastPanel.append(podcastIntro, podcastList);
  const podcastSources = {transcript: "Transcription", excerpts: "Extraits de transcription", notes: "Notes de l’épisode", headlines: "Manchettes vérifiées"};
  let podcastLoading = null, podcastData = null;
  function podcastLink(label, url) {
    const anchor = el("a", "", label);
    anchor.href = url; anchor.target = "_blank"; anchor.rel = "noopener noreferrer";
    return anchor;
  }
  function podcastDate(date) {
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(date);
    return new Intl.DateTimeFormat("fr-CA", {
      timeZone: dateOnly ? "UTC" : "America/Toronto", day: "numeric", month: "short", year: "numeric",
    }).format(new Date(dateOnly ? date + "T00:00:00Z" : date));
  }
  function podcastEpisodeContent(episode, alwaysSource = false) {
    const points = el("ul", "portal-balado-points");
    for (const point of episode.summary) {
      const item = el("li");
      // Only bold and highlights are recognized; content always becomes DOM text.
      let cursor = 0;
      for (const match of point.matchAll(/\*\*([^*\n]+)\*\*|==([^=\n]+)==/g)) {
        if (match.index > cursor) item.append(document.createTextNode(point.slice(cursor, match.index)));
        item.append(match[1] !== undefined ? el("strong", "", match[1]) : el("mark", "", match[2]));
        cursor = match.index + match[0].length;
      }
      if (cursor < point.length) item.append(document.createTextNode(point.slice(cursor)));
      points.append(item);
    }
    const actions = el("div", "portal-balado-links");
    actions.append(podcastLink("Écouter l’épisode ↗", episode.url));
    if (alwaysSource || episode.source_url !== episode.url) actions.append(podcastLink("Voir la source du résumé ↗", episode.source_url));
    return [points, actions];
  }
  function podcastWeekendTable(editions, showUrl) {
    const table = el("table", "portal-weekend-table"), head = el("thead"), header = el("tr"), body = el("tbody");
    for (const label of ["Jour", "Épisode et résumé"]) {
      const cell = el("th", "", label); cell.scope = "col"; header.append(cell);
    }
    head.append(header);
    table.append(el("caption", "", "Éditions de Bloomberg This Weekend"), head, body);
    for (const [key, label] of [["saturday", "Samedi"], ["sunday", "Dimanche"]]) {
      const row = el("tr"), day = el("th", "", label), content = el("td"); day.scope = "row";
      const episode = editions[key];
      if (episode) {
        const meta = el("div", "portal-weekend-meta");
        const date = el("time", "meta", podcastDate(episode.published_date)); date.dateTime = episode.published_date;
        meta.append(date, el("span", "portal-balado-badge", podcastSources[episode.source_kind]));
        content.append(el("strong", "portal-weekend-title", episode.title), meta, ...podcastEpisodeContent(episode, true));
      } else {
        content.append(el("p", "meta", "Aucun épisode vérifié pour cette journée."), podcastLink("Voir le balado ↗", showUrl));
      }
      row.append(day, content); body.append(row);
    }
    return table;
  }
  function renderPodcasts(data) {
    const open = new Set([...podcastList.querySelectorAll("details[open]")].map(row => row.dataset.show));
    const rows = data.shows.map(show => {
      const row = el("details", "portal-balado"); row.dataset.show = show.id; row.open = open.has(show.id);
      const toggle = el("summary", "portal-balado-toggle"), text = el("span", "portal-balado-text");
      const info = el("span", "portal-balado-info");
      const episode = show.episode;
      const weekend = show.id === "bloomberg-this-weekend" ? show.weekend_editions : null;
      text.append(el("strong", "", show.name), el("span", "", weekend ? "Éditions du samedi et du dimanche" : (episode?.title || "Aucun épisode vérifié")));
      if (weekend) info.append(el("span", "portal-balado-badge", "Deux éditions"));
      else if (episode) {
        const date = el("time", "meta", podcastDate(episode.published_date)); date.dateTime = episode.published_date;
        info.append(date, el("span", "portal-balado-badge", podcastSources[episode.source_kind]));
      }
      if (show.status === "unavailable") info.append(el("span", "portal-balado-badge", "Vérification indisponible"));
      else if (show.status === "new" && episode) info.append(el("span", "portal-balado-badge portal-balado-new", "Nouveau"));
      const marker = el("span", "portal-balado-chevron"); marker.setAttribute("aria-hidden", "true");
      toggle.append(text, info, marker); row.append(toggle);
      const content = el("div", "portal-balado-content");
      if (show.status === "unavailable" && (episode || weekend)) content.append(el("p", "meta", weekend ? "Dernières éditions vérifiées conservées, si disponibles." : "Dernier épisode vérifié conservé."));
      if (weekend) content.append(podcastWeekendTable(weekend, show.show_url));
      else if (episode) content.append(...podcastEpisodeContent(episode));
      else content.append(podcastLink("Voir le balado ↗", show.show_url));
      row.append(content);
      return row;
    });
    podcastList.replaceChildren(...rows);
  }
  function loadPodcasts() {
    if (podcastLoading) return podcastLoading;
    podcastLoading = (async () => {
      try {
        const response = await fetch("data/podcast-briefings.json", {cache: "no-store", signal: AbortSignal.timeout(12000)});
        if (!response.ok) throw new Error("Podcast data unavailable");
        const snapshot = R.podcastBriefings(await response.json());
        if (!snapshot) throw new Error("Podcast data incomplete");
        if (!podcastData || JSON.stringify(snapshot) !== JSON.stringify(podcastData)) renderPodcasts(snapshot);
        podcastData = snapshot;
        const checked = new Intl.DateTimeFormat("fr-CA", {timeZone: "America/Toronto", dateStyle: "long", timeStyle: "short"}).format(new Date(snapshot.checked_at));
        podcastStatus.textContent = "Dernière vérification : " + checked + " (Québec).";
      } catch {
        podcastStatus.textContent = podcastData
          ? "Actualisation indisponible. Les derniers résumés vérifiés sont conservés."
          : "Les résumés sont temporairement indisponibles. Réessaie avec Actualiser.";
      } finally {podcastLoading = null;}
    })();
    return podcastLoading;
  }
  move("#indicators", pane("marches", "economy"));
  $("#indicatorsTitle").textContent = "Les indicateurs économiques";
  $("#indicators .eyebrow").textContent = "Économie · Données et cycles";
  move(".policy-odds", pane("marches", "rates")); move("#yieldCurves", pane("marches", "rates"));
  const resources = move(".resources", pane("marches", "resources")); resources.open = true;
  const breadthPanel = el("section", "market-breadth"); breadthPanel.id = "marketBreadth"; pane("marches", "breadth").append(breadthPanel);
  const portfolio = move("#portfolio", pages.get("portefeuilles"));
  // Portfolio subpanels belong inside the existing component, so benchmark labels stay scoped to it.
  for (const tab of Object.keys(R.PAGES.portefeuilles.tabs)) portfolio.append(pane("portefeuilles", tab));
  const shared = $("#portfolioContent"), portfolioOverview = pane("portefeuilles", "overview");
  for (const selector of ["#portfolioBenchmark", "#portfolioBenchmarkNote", "#portfolioChart", ".portfolio-relative"]) move(selector, portfolioOverview);
  for (const selector of [".portfolio-positions-heading", "#portfolioPositions"]) move(selector, pane("portefeuilles", "positions"));
  move("#positionForm", pane("portefeuilles", "positions"));
  move("#portfolioHeatmap", pane("portefeuilles", "allocations"));
  const exposureActions = el("div", "portfolio-positions-heading");
  move("#portfolioSectorsToggle", exposureActions); move("#portfolioGeographyToggle", exposureActions);
  pane("portefeuilles", "allocations").append(exposureActions);
  for (const selector of ["#portfolioSectors", "#portfolioGeography"]) move(selector, pane("portefeuilles", "allocations"));
  $("#panel-portefeuilles-positions .portfolio-positions-heading .meta").textContent = "Positions, quantités et prix moyens enregistrés sur cet appareil.";
  for (const selector of ["#portfolioContributions", "#portfolioRisk", ".portfolio-movers"]) move(selector, pane("portefeuilles", "performance"));
  move("#portfolioEarnings", pane("portefeuilles", "earnings"));
  const transactions = pane("portefeuilles", "transactions");
  transactions.append(el("h3", "", "Historique des transactions"), el("p", "portal-empty", "Aucun journal de transactions n’est disponible dans les données actuelles. Les positions et leurs prix moyens restent accessibles dans l’onglet Positions. La performance historique est reconstituée avec les quantités actuelles, hors achats, ventes, dividendes, frais et espèces."));
  const portfolioAnalysis = pane("portefeuilles", "analysis");
  portfolioAnalysis.classList.add("portfolio-briefing");
  const analysisHeading = el("div", "section-heading"), analysisTitle = el("div");
  analysisTitle.append(el("h3", "", "Analyse du portefeuille"));
  analysisTitle.append(el("p", "committee-category", "Portefeuilles personnels · Comité d’investissement"));
  analysisHeading.append(analysisTitle, el("span", "meta portfolio-briefing-cadence", "Chaque jeudi · 3 h (Montréal)"));
  const analysisIntro = el("p", "portfolio-briefing-intro",
    "Les décisions de gestion pour OS, JMC et MCL, face à leurs benchmarks. Clôture du mercredi et dernier rapport Finviz à l’appui.");
  const analysisLatest = el("div", "committee-edition");
  const editionHead = el("div", "committee-edition-head"), editionIdentity = el("div");
  editionIdentity.append(el("p", "eyebrow", "REVUE HEBDOMADAIRE · PUBLIQUE"));
  const analysisLatestTitle = el("h4", "portfolio-briefing-latest-title", "Première édition à venir");
  analysisLatestTitle.id = "portfolioBriefingLatestTitle";
  editionIdentity.append(analysisLatestTitle);
  const editionActions = el("div", "committee-edition-actions");
  const editionLabel = el("label", "sr-only", "Édition du comité"), editionSelect = el("select", "committee-edition-select");
  editionLabel.htmlFor = "portfolioBriefingEdition"; editionSelect.id = "portfolioBriefingEdition";
  const pdfLink = el("a", "button quiet", "Ouvrir le PDF ↗"); pdfLink.id = "portfolioBriefingPdf";
  pdfLink.target = "_blank"; pdfLink.rel = "noopener noreferrer"; pdfLink.hidden = true;
  const addReport = el("button", "button quiet", "Ajouter un rapport"); addReport.type = "button"; addReport.id = "portfolioBriefingAdd";
  editionActions.append(editionLabel,editionSelect,pdfLink,addReport); editionHead.append(editionIdentity,editionActions);
  const analysisStatus = el("p", "meta"); analysisStatus.id = "portfolioBriefingStatus"; analysisStatus.setAttribute("role", "status");
  const editionMeta = el("p", "committee-edition-meta"); editionMeta.id = "portfolioBriefingMeta";
  analysisLatest.append(editionHead,editionMeta,analysisStatus);
  const committeeNav = el("div", "committee-nav"); committeeNav.setAttribute("role","tablist"); committeeNav.setAttribute("aria-label","Sections du comité");
  const analysisContent = el("div", "portfolio-briefing-content committee-workspace"); analysisContent.id = "portfolioBriefingContent";
  const committeePanels = new Map();
  for (const section of window.SavyPortfolioBriefingUtils.SECTIONS) {
    const button = el("button", "committee-tab", section.label); button.type = "button";
    button.id = "portfolioBriefingTab-" + section.id; button.dataset.committeeSection = section.id;
    button.setAttribute("role","tab"); button.setAttribute("aria-controls","portfolioBriefingPanel-"+section.id);
    button.setAttribute("aria-selected",String(section.id === "summary")); button.tabIndex = section.id === "summary" ? 0 : -1;
    committeeNav.append(button);
    const panel = el("section", "committee-panel"); panel.id = "portfolioBriefingPanel-"+section.id;
    panel.setAttribute("role","tabpanel");panel.setAttribute("aria-labelledby",button.id);panel.hidden=section.id!=="summary";
    committeePanels.set(section.id,panel);analysisContent.append(panel);
  }
  function committeeArticle(key,title,emptyText) {
    const article = el("article", "committee-reading-card"); article.append(el("h4","",title));
    const body = el("div", "committee-markdown"); body.dataset.committeeContent = key; body.dataset.emptyText = emptyText;
    article.append(body); return article;
  }
  const summaryGrid = el("div", "committee-summary-grid");
  summaryGrid.append(committeeArticle("summary","Les conclusions du comité","La synthèse et les cinq conclusions majeures apparaîtront dans la prochaine édition."),
    committeeArticle("outlook","À surveiller","Catalyseurs, résultats et événements à surveiller dans le prochain rapport."));
  committeePanels.get("summary").append(summaryGrid);
  const focusHeading = el("div", "portfolio-briefing-subheading");
  focusHeading.append(el("h4", "", "Les trois mandats"), el("p", "meta", "Une analyse distincte face à chaque benchmark"));
  const analysisCards = el("div", "portfolio-briefing-grid");
  analysisCards.id = "portfolioBriefingCards";
  for (const [name, benchmark, profile, description, portfolioId] of [
    ["OS", "FEQT", "Croissance", "Convictions, valorisation, risque actif et rotations Finviz.", "1"],
    ["JMC", "VBAL", "Équilibré", "Allocation, obligations et protection lors des corrections.", "2"],
    ["MCL", "VGRO", "Croissance équilibrée", "Croissance, diversification et efficacité des pondérations.", "3"]
  ]) {
    const sectionId = name.toLowerCase(), card = el("article", "portfolio-briefing-card committee-portfolio-card");
    const top = el("div", "portfolio-briefing-card-top");
    top.append(el("h5", "", name), el("span", "committee-benchmark", benchmark));
    const read = el("button","committee-read","Lire l’analyse "+name+" →");read.type="button";read.dataset.committeeSection=sectionId;
    card.append(top,el("p","committee-profile",profile),el("p","",description),read);analysisCards.append(card);
    const panel = committeePanels.get(sectionId);
    panel.append(committeeArticle(sectionId,name+" · "+benchmark,
      "Aucune analyse "+name+" dans l’édition affichée. La revue détaillera les positions, le risque actif, les valorisations et les décisions de gestion."));
    const links = el("div", "portfolio-briefing-shortcuts committee-data-links");
    links.append(el("span","meta","Consulter les données "+name+" :"));
    for (const [tab,label] of [["positions","Positions ↗"],["allocations","Allocations ↗"],["performance","Performance & risque ↗"],["earnings","Résultats ↗"]]) {
      const a = link(label,"portefeuilles",tab);a.dataset.committeePortfolio=portfolioId;links.append(a);
    }
    panel.append(links);
  }
  committeePanels.get("summary").append(focusHeading,analysisCards);
  const optimization = committeePanels.get("optimization");
  optimization.append(committeeArticle("comparison","Comparaison des trois portefeuilles","Les écarts à FEQT, VBAL et VGRO seront comparés selon le risque propre à chaque mandat."),
    committeeArticle("optimization","Actuel · Optimisé · Recommandé","Les scénarios, leurs hypothèses et leurs effets sur le rendement et le risque apparaîtront ici."));
  committeePanels.get("decisions").append(
    committeeArticle("recommendations","Les décisions prioritaires","Renforcer, conserver, réduire ou remplacer : les recommandations et leurs pondérations cibles seront présentées ici."),
    committeeArticle("follow_up","Suivi des recommandations","Le suivi distinguera les recommandations, les transactions confirmées et les résultats hypothétiques."));
  const reports = committeePanels.get("reports"), reportsHeading = el("div","committee-reports-heading");
  const archiveTitle = el("h4", "portfolio-briefing-archive-title", "Historique des rapports");
  const exportReports = el("button","button quiet","Exporter l’historique");exportReports.type="button";exportReports.id="portfolioBriefingExport";
  reportsHeading.append(archiveTitle,exportReports);
  const archive = el("div", "portal-archives portfolio-briefing-archives"); archive.id = "portfolioBriefingArchives";
  const editor = el("details", "portfolio-briefing-editor");
  editor.id="portfolioBriefingEditor";editor.append(el("summary", "", "Ajouter une édition sur cet appareil"));
  const form = el("form", "portfolio-briefing-form");
  const importLabel = el("label","committee-import-label","Importer le rapport remis par le comité (.json, .md ou .txt)");
  const importFile = el("input");importFile.type="file";importFile.accept=".json,.md,.txt,application/json,text/plain,text/markdown";importFile.id="portfolioBriefingImport";
  importLabel.append(importFile);
  const dateFields = el("div","committee-date-fields");
  const dateLabel = el("label", "", "Date de la revue"), dateField = el("input");
  dateField.id = "portfolioBriefingDate"; dateField.type = "date"; dateField.required = true;
  dateLabel.append(dateField);
  const dataLabel = el("label","","Date des données (facultatif)"), dataField=el("input");
  dataField.id="portfolioBriefingDataDate";dataField.type="date";dataLabel.append(dataField);dateFields.append(dateLabel,dataLabel);
  const pdfLabel = el("label","","PDF du comité dans SAVY ou lien personnel ChatGPT (facultatif)"), pdfField=el("input");
  pdfField.id="portfolioBriefingPdfUrl";pdfField.type="text";pdfField.placeholder="reports/committee/AAAA-MM-JJ-comite-investissement.pdf";pdfLabel.append(pdfField);
  const textLabel = el("label", "", "Texte du rapport"), briefingText = el("textarea");
  briefingText.id = "portfolioBriefingText"; briefingText.rows = 9; briefingText.required = true;
  briefingText.maxLength = window.SavyPortfolioBriefingUtils.MAX_LENGTH; briefingText.placeholder = "Résumé exécutif, OS, JMC, MCL, optimisation, recommandations…";
  textLabel.append(briefingText);
  const saveBriefing = el("button", "button", "Conserver la revue dans SAVY");
  saveBriefing.type = "submit"; saveBriefing.id = "portfolioBriefingSave";
  const formStatus = el("p", "meta"); formStatus.id = "portfolioBriefingFormStatus"; formStatus.setAttribute("role", "status");
  form.append(importLabel,dateFields,pdfLabel,textLabel,saveBriefing,formStatus);
  editor.append(el("p", "meta", "Importe un rapport ou colle son texte pour conserver une copie sur cet appareil. Une édition de la même date sera mise à jour."), form);
  const sourceDetails = el("details","committee-sources");sourceDetails.append(el("summary","","Méthodologie, sources et limites"));
  const sourceBody = el("div","committee-markdown");sourceBody.dataset.committeeContent="methodology";sourceBody.dataset.emptyText="Les sources et hypothèses seront conservées avec chaque édition.";sourceDetails.append(sourceBody);
  reports.append(reportsHeading,archive,editor,sourceDetails);
  portfolioAnalysis.append(analysisHeading,analysisIntro,analysisLatest,committeeNav,analysisContent,
    el("p", "meta portfolio-briefing-disclaimer", "Les éditions du comité et leurs PDF sont publics et s’ouvrent directement dans SAVY, sans activation. Les rapports déjà importés sur cet appareil restent conservés."));
  // Keep the edit form available when a portfolio is empty; only the data-dependent panels are gated.
  for (const tab of ["overview", "allocations", "performance", "earnings"]) shared.append(pane("portefeuilles", tab));
  const manage = link("Gérer mes positions ↗", "portefeuilles", "positions", "button quiet"); $("#portfolioEmpty").after(manage); manage.id = "portfolioManage";
  const methodology = $(".portfolio-method"), explanation = methodology.nextElementSibling;
  const portfolioMethod = method(methodology, "Méthode, données & confidentialité"); portfolioMethod.append(explanation); portfolio.append(portfolioMethod);
  move("#polymarket", pane("polymarket", "overview"));
  move("#weeklyReports", pane("recherche", "latest")); $("#weeklyReportsTitle").textContent = "La sélection Finviz";
  const property = el("section", "weekly-reports"); property.id = "propertyReport";
  property.append(el("p", "eyebrow", "Immobilier · Édition hebdomadaire"), el("h2", "", "Le briefing immobilier"));
  const propertyStatus = el("p", "meta"); propertyStatus.id = "propertyReportsStatus"; propertyStatus.setAttribute("role", "status"); property.append(propertyStatus);
  const propertyGrid = el("div", "weekly-reports-grid"); propertyGrid.id = "propertyReportsGrid"; property.append(propertyGrid); pane("immobilier", "latest").append(property);
  const research = pane("recherche", "latest"), plan = el("section", "research-plan"); plan.id = "researchPlan";
  const planHeading = el("div", "portal-section-heading"), planTitle = el("div");
  planTitle.append(el("p", "eyebrow", "Recherche · Finviz"), el("h2", "", "Recherche & suivi"));
  planHeading.append(planTitle, el("span", "meta", "Deux volets · une seule livraison")); plan.append(planHeading);
  const schedule = el("div", "research-schedule");
  for (const [step, title, time, note, detail] of [
    ["1 · Recherche", "Top 5 du screener Finviz", "Mercredi · 22 h", "Heure de Toronto · tâche hebdomadaire unique", "Admissibles, classement et instructions pour la prochaine clôture admissible."],
    ["2 · Suivi", "Suivi des portefeuilles Finviz", "Mercredi · 22 h", "Même livraison · heure de Toronto", "Valeurs à la dernière clôture, rendements des simulations et instructions en attente."],
  ]) {
    const card = el("article", "research-schedule-card");
    card.append(el("span", "eyebrow", step), el("h3", "", title), el("strong", "research-time", time), el("span", "meta", note), el("p", "meta", detail)); schedule.append(card);
  }
  plan.append(schedule); research.prepend(plan);
  const researchPerformance = el("section", "research-performance"); researchPerformance.id = "researchPerformance";
  researchPerformance.setAttribute("aria-label", "Suivi des portefeuilles simulés Finviz"); plan.append(researchPerformance);
  const strategies = el("details", "portal-method research-rules"); strategies.id = "researchStrategies";
  strategies.append(el("summary", "", "Règles des portefeuilles simulés"));
  const strategyList = el("div", "portal-strategies");
  for (const [title, allocation, rule] of [["Top 5 pondéré", "30 % · 25 % · 20 % · 15 % · 10 %", "Pondération selon le classement hebdomadaire."], ["B historique · Autres titres admissibles", "Équipondération", "Répartition égale entre tous les titres hors Top 5."], ["Rangs 6 à 20", "Équipondération", "Poche distincte : 9 400 USD au départ le 3 décembre 2026. Aucun historique repris des autres stratégies."]]) {
    const article = el("article"); article.append(el("h3", "", title), el("strong", "", allocation), el("p", "meta", rule)); strategyList.append(article);
  }
  strategies.append(strategyList, el("p", "meta", "Recherche et suivi sont livrés ensemble le mercredi à 22 h, heure de Toronto. Rééquilibrage simulé à la clôture du jeudi avec le dernier classement publié avant cette clôture, ou à la séance ouverte suivante en cas de congé. Base initiale historique : 10 000 USD par portefeuille A et B au 30 septembre 2026. Chaque nouvelle édition reprend le suivi des simulations et de SPY dans son résumé et son PDF, avec la date réelle des valeurs. L’état et le classeur existants conservent leurs historiques."));
  plan.append(strategies);
  for (const [page, kind] of [["recherche", "stocks"], ["immobilier", "real_estate"]]) {
    const panel = pane(page, "archives"); panel.append(el("h2", "", "Les éditions précédentes"));
    const list = el("div", "portal-archives"); list.dataset.archiveKind = kind; list.append(el("p", "meta", "Chargement des documents publiés…")); panel.append(list);
  }
  main.append($("footer"));
  $("footer p").textContent = "SAVY · Votre portail financier";
  method($(".market-section > p:last-child"), "Comprendre les cours et les périodes");

  const fundAnalysis = pane("analyses", "overview"), fundHeading = el("div", "portal-section-heading"), fundTitle = el("div");
  fundTitle.append(el("h2", "", "Portefeuilles FNB"));
  const fundFullScreen = el("a", "button quiet", "Ouvrir en plein écran ↗");
  let fundReportRefresh = "";
  const fundReportUrl = () => "reports/portefeuilles-fnb.html?v=20261106-portfolio-lists&month=" + new Intl.DateTimeFormat("fr-CA",{timeZone:"America/Toronto",year:"numeric",month:"2-digit"}).format(new Date()) + fundReportRefresh;
  fundFullScreen.href = fundReportUrl(); fundFullScreen.target = "_blank"; fundFullScreen.rel = "noopener noreferrer";
  fundHeading.append(fundTitle, fundFullScreen);
  const fundFrame = el("iframe", "portal-report-frame"); fundFrame.id = "fundAnalysisFrame";
  fundFrame.title = "Analyse des portefeuilles FNB : ratios, boussole et évolution des placements";
  let reportObserver, reportPaint;
  function fitReport() {
    cancelAnimationFrame(reportPaint);
    reportPaint = requestAnimationFrame(() => {
      const content = fundFrame.contentDocument?.querySelector(".wrap");
      if (!content || !fundFrame.clientWidth) return;
      // Measure content, not the document viewport: the frame must shrink as well as grow.
      const height = Math.ceil(content.getBoundingClientRect().height) + 1;
      if (height > 0 && fundFrame.style.height !== height + "px") fundFrame.style.height = height + "px";
    });
  }
  function syncReportTheme() {
    const root = fundFrame.contentDocument?.documentElement;
    if (root) {root.classList.add("in-dashboard"); root.dataset.theme = document.documentElement.dataset.theme;}
    fitReport();
  }
  fundFrame.addEventListener("load", () => {
    reportObserver?.disconnect(); syncReportTheme();
    const content = fundFrame.contentDocument?.querySelector(".wrap");
    if (content && typeof ResizeObserver !== "undefined") {
      reportObserver = new ResizeObserver(fitReport); reportObserver.observe(content);
    }
  });
  window.addEventListener("resize", fitReport);
  new MutationObserver(syncReportTheme).observe(document.documentElement, {attributes: true, attributeFilter: ["data-theme"]});
  function strategyPrivateLink(label) {
    const item = el("a", "button", label);
    // Only the protected site address goes into SAVY. No private data or access token.
    item.href = "https://strategie-f-journal.gentle-newt-9113.chatgpt.site";
    item.target = "_blank";
    item.rel = "noopener noreferrer";
    return item;
  }
  const strategyShortcut = el("section", "strategy-f-card");
  strategyShortcut.setAttribute("aria-labelledby", "strategyFShortcutTitle");
  const strategyShortcutTitle = el("h3", "", "Stratégie F");
  strategyShortcutTitle.id = "strategyFShortcutTitle";
  strategyShortcut.append(strategyShortcutTitle,
    el("p", "meta", "Signaux SOXL/SOXS et journal de transactions dans ton tableau privé."),
    strategyPrivateLink("Ouvrir Stratégie F ↗"));
  fundAnalysis.append(fundHeading, fundFrame, strategyShortcut);

  const strategyPanel = pane("analyses", "strategie-f"), strategyCard = el("section", "strategy-f-card");
  const strategyTitle = el("h2", "", "Stratégie F");
  strategyTitle.id = "strategyFTitle";
  strategyPanel.setAttribute("aria-labelledby", strategyTitle.id);
  strategyCard.append(el("p", "eyebrow", "Tableau privé"), strategyTitle,
    el("p", "", "Consulte le dernier signal SOXL/SOXS, le plan de séance et ton journal de transactions."),
    strategyPrivateLink("Ouvrir le tableau privé ↗"),
    el("p", "meta", "Vérification après chaque séance vers 18 h 30, heure du Québec. Contrôle de secours à 21 h 30. Aucun ordre automatique."));
  strategyPanel.append(strategyCard);

  const dashboard = pane("dashboard", "overview"), dashboardMoves = [];
  dashboard.append(el("p", "eyebrow", "SAVY · Vue intégrale"), el("h2", "", "Dashboard complet"),
    el("p", "meta dashboard-intro", "Tous les graphiques, portefeuilles et dernières analyses sur une seule page, comme dans la vue d’origine."));
  function syncDashboard(show) {
    if (show && !dashboardMoves.length) {
      for (const selector of ["#updated", "#kpis", "#fearGreed", ".policy-odds", "#briefingCard", ".market-section", "#portfolio", "#yieldCurves", "#indicators", ".resources", "#polymarket", "#propertyReport", "#weeklyReports"]) {
        const node = $(selector); if (!node) continue;
        const marker = document.createComment("Dashboard component returns here"); node.before(marker);
        dashboardMoves.push({node, marker}); dashboard.append(node);
      }
    } else if (!show && dashboardMoves.length) {
      for (const {node, marker} of dashboardMoves.splice(0).reverse()) marker.replaceWith(node);
    }
  }

  const marketTools = el("div", "portal-chart-tools");
  const marketLabel = el("label", "", "Marché"), marketSelect = el("select"); marketSelect.id = "marketSelect"; marketLabel.append(marketSelect);
  const marketAll = el("button", "button quiet", "Voir tous les indices"); marketAll.type = "button"; marketAll.id = "marketShowAll"; marketAll.setAttribute("aria-pressed", "false");
  marketAll.addEventListener("click", () => {allMarkets = !allMarkets; syncMarkets(); window.dispatchEvent(new Event("resize"));});
  marketTools.append(marketLabel, marketAll); const marketExpand = el("button", "button quiet", "Agrandir ↗"); marketExpand.type = "button"; marketExpand.id = "marketExpand"; marketTools.append(marketExpand);
  $("#marketGrid").before(marketTools);
  const marketLayout = el("div", "portal-market-layout"); $("#marketGrid").before(marketLayout);
  const watchlist = el("div", "portal-market-watchlist"); watchlist.id = "marketWatchlist"; watchlist.setAttribute("aria-label", "Choisir un marché"); marketLayout.append(watchlist, $("#marketGrid"));
  marketSelect.addEventListener("change", () => selectMarket(marketSelect.value));
  const portfolioExpand = el("button", "button quiet", "Agrandir ↗"); portfolioExpand.type = "button"; portfolioExpand.id = "portfolioExpand"; $(".portfolio-period-controls").append(portfolioExpand);

  const dialog = el("dialog", "portal-expand"); dialog.id = "expandDialog"; dialog.setAttribute("aria-labelledby", "expandTitle");
  const dialogHead = el("div", "dialog-header"), dialogTitle = el("h2"); dialogTitle.id = "expandTitle";
  const close = el("button", "button quiet", "Fermer ×"); close.type = "button"; close.id = "closeExpand"; dialogHead.append(dialogTitle, close);
  const dialogBody = el("div", "portal-expand-body"); dialog.append(dialogHead, dialogBody); document.body.append(dialog);
  function expand(node, title, trigger) {
    if (expanded) {dialog.close(); restoreExpanded();}
    const marker = document.createComment("Expanded component returns here"); node.before(marker);
    expanded = {node, marker, trigger}; dialogTitle.textContent = title; dialogBody.append(node); dialog.showModal(); window.dispatchEvent(new Event("resize"));
  }
  close.addEventListener("click", () => dialog.close());
  function restoreExpanded() {if (expanded) {const {node, marker, trigger} = expanded; marker.replaceWith(node); expanded = null; window.dispatchEvent(new Event("resize")); trigger.focus();}}
  dialog.addEventListener("close", restoreExpanded);
  marketExpand.addEventListener("click", () => expand($(".market-section"), "Marchés · graphique détaillé", marketExpand));
  portfolioExpand.addEventListener("click", () => expand(shared, "Portefeuille · vue détaillée", portfolioExpand));

  function syncIndicators() {
    for (const card of $("#grid").children) card.hidden = false;
    $("#grid").classList.add("portal-compare", "portal-macro-all");
  }
  function selectMarket(id) {marketId = id; allMarkets = false; syncMarkets();}
  function syncMarkets() {
    const dashboard = active.page === "dashboard", all = dashboard || allMarkets;
    marketTools.hidden = dashboard; watchlist.hidden = all; marketLabel.hidden = all;
    marketLayout.classList.toggle("portal-all-markets", all);
    marketAll.setAttribute("aria-pressed", String(allMarkets)); marketAll.textContent = allMarkets ? "Revenir à la sélection" : "Voir tous les indices";
    const cards = [...$("#marketGrid").children]; marketSelect.replaceChildren(); watchlist.replaceChildren();
    for (const card of cards) {
      const id = card.dataset.id, title = card.querySelector("h4").textContent;
      const option = el("option", "", title); option.value = id; marketSelect.append(option); card.hidden = !all && id !== marketId;
      const row = el("button", "portal-watch-row"); row.type = "button"; row.dataset.market = id; row.setAttribute("aria-pressed", String(id === marketId));
      row.append(el("strong", "", title), el("span", "", card.querySelector(".market-value").textContent), el("span", card.querySelector(".market-return").className, card.querySelector(".market-return").textContent));
      row.addEventListener("click", () => selectMarket(id)); watchlist.append(row);
    }
    marketSelect.value = marketId;
  }
  function homeMarkets(data) {
    marketData = data || marketData; if (!marketData) {ticker.textContent = "Cotations indisponibles · consulter Marchés pour les sources et les périodes disponibles."; return;}
    ticker.replaceChildren();
    for (const original of marketData.series) {
      const point = window.SavyLiveQuotes?.marketPoint(original) || original;
      const session = window.SavyLiveQuotes?.marketSession(original);
      const period = session?.available ? session : U.marketPeriod(point, "1D");
      const item = link("", "marches", "indices", "portal-ticker-item"); item.dataset.market = original.id;
      const stamp = point.current_quote?.timestamp || point.date;
      item.title = point.current_quote ? window.IntradayUtils.label(point.current_quote) : "Clôture du " + (point.date || "date indisponible");
      item.append(el("span", "", original.title.replace("Indice ", "")), el("strong", "", U.formatNumber(point.value, 2) + (["EEM", "FEQT"].includes(original.id) ? " " + point.unit : "")),
        el("span", "change " + (period.percent > 0 ? "up" : period.percent < 0 ? "down" : "flat"), U.validNumber(period.percent) ? (period.percent > 0 ? "+" : "") + U.formatNumber(period.percent, 2) + " %" : "Variation indisponible"), el("small", "meta", stamp ? String(stamp).slice(0, 10) : "Indisponible"));
      ticker.append(item);
    }
  }
  function homeBriefing(briefing, cached) {
    newsList.replaceChildren();
    newsDate.textContent = briefing ? "Édition du " + U.observationLabel(briefing.edition_date) + (cached ? " · copie conservée" : "") : "Édition indisponible";
    if (!briefing) {newsList.append(el("p", "meta", "Aucune nouvelle vérifiée disponible. Réessaie avec Actualiser.")); return;}
    for (const [index, story] of briefing.stories.slice(0, 3).entries()) {
      const item = link("", "accueil", "news", "portal-headline"); item.dataset.story = index;
      item.append(el("span", "eyebrow", story.topic), el("h4", "", story.title));
      if (index === 0) item.append(el("p", "", story.summary));
      item.append(el("span", "meta", story.source_label + " · " + story.published_date)); newsList.append(item);
    }
  }
  function homeReports(data, cached) {
    latestGrid.replaceChildren();
    for (const [kind, page, label] of [["stocks", "recherche", "SÉLECTION FINVIZ"], ["real_estate", "immobilier", "IMMOBILIER"]]) {
      const report = data?.reports[kind], item = link("", page, "latest", "portal-report-link");
      item.append(el("span", "eyebrow", label), el("strong", "", report ? kind === "stocks" ? report.stocks.length + " titres à l’étude" : "Dernier briefing" : "Édition indisponible"), el("span", "meta", report ? U.observationLabel(report.edition_date) + (cached ? " · copie conservée" : "") : "Source en attente")); latestGrid.append(item);
    }
  }
  async function archives() {
    let data;
    try {const response = await fetch("data/report-archive.json?v=" + Date.now(), {cache: "no-store", signal: AbortSignal.timeout(12000)}); if (!response.ok) throw new Error(); data = await response.json();} catch { /* Explicit empty state; never invent previous reports. */ }
    for (const host of document.querySelectorAll("[data-archive-kind]")) {
      host.replaceChildren(); const rows = R.archiveEntries(data, host.dataset.archiveKind);
      for (const row of rows) {
        const item = el("a", "portal-archive-row"); item.href = row.path; item.target = "_blank"; item.rel = "noopener noreferrer";
        item.append(el("strong", "", "Édition du " + U.observationLabel(row.date)), el("span", "meta", "Ouvrir le PDF ↗")); host.append(item);
      }
      if (!rows.length) host.append(el("p", "portal-empty", "Aucune archive publiée disponible pour le moment."));
    }
  }
  function applyRoute(focus = false) {
    active = R.route(location.hash); if (dialog.open) {dialog.close(); restoreExpanded();}
    const all = active.page === "dashboard"; syncDashboard(all);
    for (const [id, page] of pages) page.hidden = active.page !== id;
    for (const [id, panel] of panels) panel.hidden = !(all && id.startsWith("portefeuilles/")) && id !== active.page + "/" + active.tab;
    for (const item of nav.children) {if (item.dataset.page === active.page) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");}
    for (const item of document.querySelectorAll(".portal-tabs a")) {if (item.dataset.tab === active.tab && item.closest(".portal-page").dataset.page === active.page) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");}
    document.title = "SAVY · " + R.PAGES[active.page].label;
    document.body.dataset.page = active.page;
    portfolio.classList.toggle("portfolio-analysis-view", active.page === "portefeuilles" && active.tab === "analysis");
    if (active.page === "analyses" && active.tab === "overview") {const url=fundReportUrl();fundFullScreen.href=url;if(fundFrame.getAttribute("src")!==url)fundFrame.src=url;fitReport();}
    $("#portfolioManage").hidden = all || active.tab === "positions";
    syncIndicators(); syncMarkets();
    if (active.page === "accueil" && active.tab === "balados") loadPodcasts();
    window.scrollTo({top: 0, behavior: "instant"}); window.dispatchEvent(new Event("resize"));
    if (focus) {const panel = pane(active.page, active.tab); panel.tabIndex = -1; panel.focus({preventScroll: true});}
    document.dispatchEvent(new CustomEvent("savy:navigate", {detail: {...active}}));
  }
  function navigate(page, tab, focus = false) {
    const url = R.address(location.href, page, tab || Object.keys(R.PAGES[page].tabs)[0]);
    if (url !== location.href) history.pushState(null, "", url); applyRoute(focus);
  }
  document.addEventListener("click", event => {
    const anchor = event.target.closest?.("a[href^='#']"); if (!anchor || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const hash = anchor.getAttribute("href"), route = R.route(hash);
    if (!hash.startsWith("#view=") && !["#portfolio", "#indicators", "#yieldCurves", "#weeklyReports", "#fearGreed", "#briefingCard", "#polymarket"].includes(hash)) return;
    event.preventDefault(); if (anchor.dataset.market) selectMarket(anchor.dataset.market);
    navigate(route.page, route.tab, event.detail === 0);
    if (anchor.dataset.story) {
      $("#briefingCard").open = true;
      $("#briefingParagraph").children[Number(anchor.dataset.story)]?.scrollIntoView({block: "start"});
    }
  });
  window.addEventListener("hashchange", () => applyRoute()); window.addEventListener("popstate", () => applyRoute());
  document.addEventListener("savy:quotes", () => homeMarkets());
  $("#refreshButton").addEventListener("click", async () => {
    archives();
    if (active.page === "accueil" && active.tab === "balados") loadPodcasts();
    fundFrame.contentWindow?.SavyFnbPerformance?.refresh();
    if (fundFrame.getAttribute("src")) {
      try {
        const response = await fetch("data/fnb-analysis.json", {cache: "no-store"});
        if (!response.ok) return;
        const latest = await response.json();
        const current = JSON.parse(fundFrame.contentDocument?.getElementById("analysis")?.textContent || "{}");
        if (JSON.stringify(latest.order) !== JSON.stringify(current.order) || JSON.stringify(latest.dates) !== JSON.stringify(current.dates)) {
          fundReportRefresh = "&refresh=" + Date.now();
          fundFullScreen.href = fundReportUrl();
          fundFrame.src = fundReportUrl();
        }
      } catch { /* Keep the displayed report and its selections during an outage. */ }
    }
  });
  window.SavyPortal = {navigate, syncIndicators, syncMarkets, homeMarkets, homeBriefing, homeReports, preserveRoute: url => R.preserveRoute(url, location.href)};
  applyRoute(); archives();
})();



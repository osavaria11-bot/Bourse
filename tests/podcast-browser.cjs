"use strict";
const assert = require("node:assert/strict");
const {createServer} = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");
const root = path.resolve(__dirname, "..");
const types = {".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".json":"application/json"};
const server = createServer((req, res) => {
  const route = new URL(req.url, "http://localhost").pathname, file = path.resolve(root, "." + (route === "/" ? "/index.html" : route));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {res.writeHead(404); res.end(); return;}
  res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});
const names = ["Bloomberg Tech", "Bloomberg News Now", "Bloomberg This Weekend", "Paul Arcand", "WSJ What’s News", "FT News Briefing", "All-In", "Bloomberg Daybreak: US Edition"];
const fixture = {schema_version:1, checked_at:"2026-12-02T13:00:00Z", shows:names.map((name, i) => ({
  id:i===2 ? "bloomberg-this-weekend" : i===6 ? "all-in" : i===7 ? "bloomberg-daybreak-us" : "show-" + i, name, show_url:"https://example.com/show-" + i, status:i===5 ? "unavailable" : i===1 ? "new" : "unchanged",
  episode:i===5 ? null : {
    title:"Épisode vérifié " + i, published_date:"2026-12-01", url:"https://example.com/episode-" + i,
    source_kind:["transcript", "excerpts", "notes", "headlines"][i % 4], source_url:"https://example.com/source-" + i,
    summary:["**En bref :** Point essentiel " + i, "Détail supplémentaire **<img src=x>** et ==13 G$ US==, ==<img>== et **marque incomplète"],
  },
}))};
const weekend = fixture.shows[2];
const saturday = {...weekend.episode, title:"Grand écran", published_date:"2026-11-28",
  url:"https://example.com/weekend-saturday", source_url:"https://example.com/weekend-source-saturday", summary:["**En bref :** Détail propre au samedi"]};
const sunday = {...weekend.episode, title:"Nouvelles du week-end", published_date:"2026-11-29",
  url:"https://example.com/weekend-sunday", source_url:"https://example.com/weekend-source-sunday", summary:["Détail propre au dimanche"]};
weekend.weekend_editions = {saturday, sunday};
weekend.episode = sunday;
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({headless:true, executablePath:process.env.PODCAST_CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}}), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("https://**", route => route.abort());
    let outage = false, requests = 0;
    await page.route("**/data/podcast-briefings.json", route => {
      requests++;
      return outage ? route.fulfill({status:503, body:""}) : route.fulfill({json:fixture});
    });
    const home = "http://127.0.0.1:" + server.address().port, podcasts = "#view=accueil&tab=balados";
    await page.goto(home);
    assert.equal(requests, 0, "The feed is not loaded until the tab opens");
    assert.deepEqual(await page.locator("#page-accueil .portal-tabs a").allTextContents(), ["Vue d’ensemble", "Actualités & audio", "Balados"]);
    await page.getByRole("link",{name:"Balados",exact:true}).click();
    await page.locator("#podcastRows details").nth(7).waitFor();
    assert.equal(new URL(page.url()).hash, podcasts);
    assert.deepEqual(await page.locator(".portal-balado-text strong").allTextContents(), names);
    assert.match(await page.locator("#panel-accueil-balados [role=status]").textContent(), /Dernière vérification.*8 h 00/);
    assert.equal(await page.getByText("Point essentiel 0").isVisible(), false);
    await page.locator("#podcastRows summary").first().focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.getByText("Point essentiel 0").isVisible(), true);
    assert.deepEqual(await page.locator('[data-show="show-0"] .portal-balado-points strong').allTextContents(), ["En bref :", "<img src=x>"]);
    assert.deepEqual(await page.locator('[data-show="show-0"] .portal-balado-points mark').allTextContents(), ["13 G$ US","<img>"]);
    assert.equal(await page.locator('[data-show="show-0"] .portal-balado-points img').count(), 0);
    assert.doesNotMatch(await page.locator('[data-show="show-0"] .portal-balado-points').textContent(), /==/);
    assert.match(await page.locator('[data-show="show-0"] .portal-balado-points').textContent(), /marque incomplète/);
    assert.equal(await page.locator("#podcastRows time").first().getAttribute("datetime"), "2026-12-01");
    assert.deepEqual(await page.locator(".portal-balado-badge").allTextContents(), ["Transcription", "Extraits de transcription", "Nouveau", "Deux éditions", "Notes de l’épisode", "Notes de l’épisode", "Manchettes vérifiées", "Transcription", "Vérification indisponible", "Notes de l’épisode", "Manchettes vérifiées"]);
    assert.equal(await page.getByRole("link",{name:/Écouter l’épisode/}).getAttribute("href"), "https://example.com/episode-0");
    assert.equal(await page.getByRole("link",{name:/Voir la source du résumé/}).getAttribute("rel"), "noopener noreferrer");
    const weekendDisclosure = page.locator('[data-show="bloomberg-this-weekend"]');
    await weekendDisclosure.locator("summary").click();
    const table = weekendDisclosure.getByRole("table",{name:"Éditions de Bloomberg This Weekend"});
    const entries = table.locator("tbody tr");
    assert.equal(await entries.count(), 2);
    assert.deepEqual(await table.getByRole("rowheader").allTextContents(), ["Samedi", "Dimanche"]);
    assert.deepEqual(await table.locator("time").evaluateAll(nodes => nodes.map(node => node.dateTime)), ["2026-11-28", "2026-11-29"]);
    for (const [i, episode] of [saturday, sunday].entries()) {
      const row = entries.nth(i);
      assert.equal(await row.getByText(episode.title).isVisible(), true);
      assert.equal(await row.getByText(episode.summary[0].split("**").at(-1).trim()).isVisible(), true);
      assert.equal(await row.getByRole("link",{name:/Écouter/}).getAttribute("href"), episode.url);
      assert.equal(await row.getByRole("link",{name:/Voir la source/}).getAttribute("href"), episode.source_url);
    }
    assert.equal(await entries.first().locator(".portal-balado-points strong").textContent(), "En bref :");
    await page.setViewportSize({width:320,height:740});
    assert.equal(await table.isVisible(), true);
    await page.locator('[data-show="all-in"] summary').click();
    assert.equal(await page.getByText("Point essentiel 6").isVisible(), true);
    const daybreak = page.locator('[data-show="bloomberg-daybreak-us"]');
    await daybreak.locator("summary").click();
    assert.equal(await daybreak.getByText("Point essentiel 7").isVisible(), true);
    assert.equal(await daybreak.getByRole("link",{name:/Écouter/}).getAttribute("href"), "https://example.com/episode-7");
    assert.equal(await table.evaluate(node => node.scrollWidth > node.clientWidth), false);
    await page.locator('[data-show="show-5"] summary').click();
    assert.equal(await page.getByRole("link",{name:/Voir le balado/}).isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const beforeRefresh = requests;
    outage = true;
    await page.locator("#refreshButton").click();
    await page.getByText(/Les derniers résumés vérifiés sont conservés/).waitFor();
    assert.ok(requests > beforeRefresh);
    assert.equal(await page.locator("#podcastRows details").count(), 8);
    assert.equal(await page.getByText("Point essentiel 0").isVisible(), true);
    outage = false;
    await page.goto(home + podcasts);
    await page.locator("#podcastRows details").nth(7).waitFor();
    assert.equal(await page.getByRole("heading",{name:"Balados"}).isVisible(), true);
    fixture.shows[2].weekend_editions.saturday = null;
    await page.reload();
    await page.locator('[data-show="bloomberg-this-weekend"] summary').click();
    assert.equal(await page.getByText("Aucun épisode vérifié pour cette journée.").isVisible(), true);
    assert.equal(await page.getByText(sunday.summary[0]).isVisible(), true);
    assert.deepEqual(errors, []);
    console.log("Balados: navigation, huit lignes, sources, clavier, mobile, Actualiser, panne et lien direct.");
  } finally {await browser.close();}
})().catch(error => {console.error(error); process.exitCode=1;}).finally(() => server.close());

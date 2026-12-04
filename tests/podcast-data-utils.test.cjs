const { test } = require('node:test');
const assert = require('node:assert/strict');
const data = require('../data/podcast-briefings.json');
const { podcastBriefings } = require('../js/portal-utils.js');
const expected = ['bloomberg-tech', 'bloomberg-news-now', 'bloomberg-this-weekend',
  'paul-arcand', 'wsj-whats-news', 'ft-news-briefing', 'all-in', 'bloomberg-daybreak-us'];
function https(value) {
  assert.equal(typeof value, 'string');
  const parsed = new URL(value);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.username + parsed.password, '');
}
test('public podcast snapshot has exactly eight stable shows and traceable summaries', () => {
  assert.equal(data.schema_version, 1);
  assert.ok(Number.isFinite(Date.parse(data.checked_at)));
  assert.deepEqual(data.shows.map(show => show.id), expected);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Toronto',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(data.checked_at));
  for (const show of data.shows) {
    assert.ok(show.name.trim());
    https(show.show_url);
    assert.ok(['new', 'unchanged', 'unavailable'].includes(show.status));
    if (!show.episode) {
      assert.equal(show.status, 'unavailable');
      continue;
    }
    const e = show.episode;
    assert.ok(e.title.trim());
    assert.ok(Number.isFinite(Date.parse(e.published_date)));
    assert.ok(e.published_date.slice(0, 10) <= today);
    https(e.url);
    https(e.source_url);
    assert.ok(['transcript', 'excerpts', 'notes', 'headlines'].includes(e.source_kind));
    assert.ok(e.summary.length >= 2 && e.summary.length <= 14);
    assert.ok(e.summary.every(s => typeof s === 'string' && s.trim().length > 0 && s.length <= 700));
  }
});

test('Bloomberg This Weekend preserves distinct correctly dated Saturday and Sunday editions', () => {
  const show = data.shows.find(s => s.id === 'bloomberg-this-weekend');
  const editions = show.weekend_editions;
  assert.deepEqual(Object.keys(editions).sort(), ['saturday', 'sunday']);
  const dates = [];
  for (const [key, day] of [['saturday', 6], ['sunday', 0]]) {
    const e = editions[key];
    if (e === null) continue;
    const iso = e.published_date.slice(0, 10);
    assert.equal(new Date(iso + 'T00:00:00Z').getUTCDay(), day);
    https(e.url);
    https(e.source_url);
    assert.ok(['transcript', 'excerpts', 'notes', 'headlines'].includes(e.source_kind));
    assert.ok(e.summary.length >= 2 && e.summary.length <= 14);
    assert.ok(e.summary.every(s => s.trim().length > 0 && s.length <= 700));
    dates.push(e);
  }
  assert.ok(dates.length > 0);
  dates.sort((a, b) => a.published_date.localeCompare(b.published_date));
  assert.deepEqual(show.episode, dates.at(-1));
});

test("adds Daybreak and still accepts the previous six- and seven-show snapshots", () => {
  assert.equal(podcastBriefings(data), data);
  const previous = {...data, shows: data.shows.slice(0, 6)};
  assert.equal(podcastBriefings(previous), previous);
  const seven = {...data, shows: data.shows.slice(0, 7)};
  assert.equal(podcastBriefings(seven), seven);
  const wrong = {...data, shows: [...seven.shows, {...data.shows[7], id: "unlisted"}]};
  assert.equal(podcastBriefings(wrong), null);
});

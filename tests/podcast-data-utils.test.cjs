const { test } = require('node:test');
const assert = require('node:assert/strict');
const data = require('../data/podcast-briefings.json');
const expected = ['bloomberg-tech', 'bloomberg-news-now', 'bloomberg-this-weekend',
  'paul-arcand', 'wsj-whats-news', 'ft-news-briefing'];
function https(value) {
  assert.equal(typeof value, 'string');
  const parsed = new URL(value);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.username + parsed.password, '');
}
test('public podcast snapshot has exactly six stable shows and traceable summaries', () => {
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

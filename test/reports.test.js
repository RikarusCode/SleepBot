const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCsv } = require("../src/reports/csv");
const { buildWeeklySummary } = require("../src/reports/weekly-summary");
const { PT, at, setup } = require("./helpers");

test("naps count toward the day but not longest/shortest, and skip rating prompts", () => {
  const { db, say, rows, night } = setup();
  night("2026-01-05T23:00", "2026-01-06T07:00");
  assert.doesNotMatch(say("2026-01-06T14:00", "gn nap").text, /energetic/);
  assert.doesNotMatch(say("2026-01-06T15:00", "gm").text, /energetic/);
  assert.deepEqual(rows().map((r) => r.type), ["sleep", "nap"]);
  const text = buildWeeklySummary(db.getCompletedSleeps(), at("2026-01-12T09:00"), PT);
  assert.match(text, /<@1>: \*\*9h\*\* \(1 day, 1 nap\)/);
  assert.match(text, /Shortest sleep:\*\* 8h /);
  assert.match(text, /Jan 5 - Jan 11/);
  assert.match(buildWeeklySummary([], at("2026-01-12T09:00"), PT), /No completed/);
});

test("CSV escapes notes", () => {
  const { db, say } = setup();
  say("2026-01-09T23:00", 'gn "pset, then \'sleep\'\nfinally"');
  say("2026-01-10T07:00", "gm");
  assert.match(buildCsv(db.getCompletedSleeps()), /,"pset, then 'sleep' finally",/);
});

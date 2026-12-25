const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");
const { parseMessage } = require("../src/core/parse");
const { resolveZone, suggestZones } = require("../src/core/zones");
const { timeZone } = require("../src/core/entries");
const { PT, at, setup } = require("./helpers");

test("missing am/pm always asks, whatever time of day it is", () => {
  for (const when of ["2026-01-10T02:50", "2026-01-10T09:30", "2026-01-10T14:50", "2026-01-10T15:00", "2026-01-10T22:00"]) {
    const { db, say, pick } = setup();
    const reply = say(when, "gn (8:54)");
    assert.deepEqual(reply.choices.map((c) => c.label), ["8:54 AM", "8:54 PM"]);
    assert.equal(db.getOpenSleep("1"), null);
    pick(reply, "8:54 PM");
    const { bed_ms } = db.getOpenSleep("1");
    assert.equal(DateTime.fromMillis(bed_ms, { zone: PT }).toFormat("HH:mm"), "20:54");
    assert.ok(bed_ms <= at(when));
  }
});

test("without a date, typed times mean the last time that happened", () => {
  for (const when of ["2026-01-10T10:00", "2026-01-10T11:30", "2026-01-10T21:59"]) {
    const { db, say } = setup();
    say(when, "gn 11pm");
    assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-09T23:00"));
  }
  for (const [when, text, labels] of [
    ["2026-01-10T22:55", "gn 11pm", ["Fri Jan 9, 11:00 PM PT", "Sat Jan 10, 11:00 PM PT"]],
    ["2026-01-10T23:59", "gn 12am", ["Sat Jan 10, 12:00 AM PT", "Sun Jan 11, 12:00 AM PT"]],
  ]) {
    const { db, say, pick } = setup();
    const ask = say(when, text);
    assert.deepEqual(ask.choices.map((c) => c.label), labels);
    assert.equal(db.getOpenSleep("1"), null);
    pick(ask, labels[1]);
    assert.equal(db.getOpenSleep("1").bed_zone_flagged, 0);
    assert.ok(db.getOpenSleep("1").bed_ms > at(when));
  }
});

test("a full night, and gm (11:30am) is not 30 minutes", () => {
  const { say, rows } = setup();
  say("2026-01-09T23:00", "gn !6");
  assert.match(say("2026-01-10T12:00", "gm 11:30am !8").text, /^☀️ 11:00 PM → 11:30 AM, \*\*12h 30m\*\*$/);
  const [r] = rows();
  assert.equal(r.duration_minutes, "750");
  assert.equal(r.bed_time_local, "2026-01-09 23:00:00");
  assert.equal(r.bed_time_utc, "2026-01-10T07:00:00Z");
  assert.equal(r.bed_hour_from_midnight, "-1");
  assert.equal(r.wake_hour, "11.5");
  assert.equal(r.wake_date, "2026-01-10");
  assert.equal(r.wake_weekday, "Saturday");
  assert.deepEqual([r.evening_energy, r.morning_energy], ["6", "8"]);
  assert.deepEqual([r.bed_time_source, r.wake_time_source], ["live", "typed"]);
});

test("gm refuses instead of guessing", () => {
  const { db, say } = setup();
  assert.match(say("2026-01-10T07:00", "gm").text, /don't have an open `gn`/);
  say("2026-01-10T01:00", "gn");
  assert.match(say("2026-01-10T07:00", "gm 12:30am").text, /before your `gn`/);
  assert.match(say("2026-01-11T09:00", "gm").text, /over 24 hours/);
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-10T01:00"));
});

test("a second gn asks before replacing", () => {
  const { db, say, rows, pick } = setup();
  say("2026-01-09T23:00", "gn");
  const ask = say("2026-01-10T23:30", "gn");
  assert.match(ask.text, /Fri Jan 9, 11:00 PM PT.*gm 7am jan 10/s);
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-09T23:00"));

  // Cancel, finish the old night, then gn again.
  assert.match(pick(ask, "Cancel").text, /Kept/);
  say("2026-01-10T23:31", "gm 7am jan 10");
  assert.match(say("2026-01-10T23:32", "gn").text, /^🌙 11:32 PM$/);
  assert.equal(rows()[0].duration_minutes, "480");

  // Replace, even if the button is pressed the next morning.
  const again = say("2026-01-11T00:30", "gn");
  pick(again, "Replace it");
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-11T00:30"));
  assert.match(pick(again, "Replace it").text, /Replace it with/); // a stale button asks again
  say("2026-01-11T07:30", "gm");
  assert.equal(rows()[1].duration_minutes, "420");
  assert.equal(db.countIncomplete(), 1);
});

test("overlapping sleep is refused", () => {
  const { say, rows, night } = setup();
  night("2026-01-09T23:00", "2026-01-10T07:00");
  assert.match(say("2026-01-10T09:05", "gn 3am").text, /overlaps `#1`/);
  assert.match(say("2026-01-10T09:05", "gn 3am jan 10").text, /overlaps/);
  say("2026-01-10T09:05", "gn 10pm jan 9");
  assert.match(say("2026-01-10T09:06", "gm 6am jan 10").text, /overlaps/);
  assert.equal(rows().length, 1);
});

test("several old days can be filled in without touching tonight", () => {
  const { db, say, rows } = setup();
  say("2026-12-24T01:00", "gn");
  assert.match(say("2026-12-24T12:00", "gn 11pm dec 20 ET").text, /gm 7am dec 21/);
  say("2026-12-24T12:01", "!4");
  assert.match(say("2026-12-24T12:02", "gm 7am dec 21 !9").text, /11:00 PM → 7:00 AM, \*\*8h\*\*/);
  say("2026-12-24T12:03", "gn 1am dec 22");
  say("2026-12-24T12:04", "gm 9am dec 22");
  say("2026-12-24T12:05", "gn 11pm dec 22");
  say("2026-12-24T12:06", "gm 7am dec 23");
  say("2026-12-24T12:07", "!3");
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-12-24T01:00"));
  say("2026-12-24T12:08", "gm 9am");
  assert.deepEqual(rows().map((r) => [r.wake_date, r.duration_minutes, r.evening_energy, r.morning_energy]), [
    ["2026-12-21", "480", "4", "9"], ["2026-12-22", "480", "5", "5"], ["2026-12-23", "480", "5", "3"], ["2026-12-24", "480", "5", "5"],
  ]);
  assert.match(say("2026-12-24T12:09", "gm 7am dec 10").text, /no unfinished `gn`/);
});

test("a missing am/pm is still asked for when there's a date", () => {
  const { db, say, pick } = setup();
  pick(say("2026-12-24T12:00", "gn 8:54 yesterday"), "8:54 PM");
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-12-23T20:54"));
});

test("every row has a zone: Pacific by default, own default, or flagged once", () => {
  const { db, say, rows } = setup();
  say(at("2026-01-09T23:00", "America/Chicago"), "gn", "2");
  say(at("2026-01-10T07:00", "America/Chicago"), "gm", "2");
  db.saveUser("1", "user1");
  timeZone(db, { user: { id: "1" }, arg: "CST" });
  say(at("2026-01-10T23:00", "America/Chicago"), "gn");
  say(at("2026-01-11T07:00", "America/Chicago"), "gm");
  say(at("2026-01-11T23:00", "America/New_York"), "gn ET");
  say(at("2026-01-12T09:00", "America/New_York"), "gm 7am");
  say(at("2026-01-12T23:00", "America/Chicago"), "gn 10:30pm");
  say(at("2026-01-13T07:00", "America/New_York"), "gm EST");
  const r = rows();
  assert.deepEqual(r.map((x) => [x.bed_timezone, x.wake_timezone, x.bed_time_local.slice(11, 16), x.wake_time_local.slice(11, 16)]), [
    [PT, PT, "21:00", "05:00"],
    ["America/Chicago", "America/Chicago", "23:00", "07:00"],
    ["America/New_York", "America/New_York", "23:00", "07:00"],
    ["America/Chicago", "America/New_York", "22:30", "07:00"],
  ]);
  assert.equal(r[3].duration_minutes, "450");
  for (const text of ["CT", "cst", "C.D.T.", "central", "Central Time", "central standard time", "US Central", "us/central", "Chicago", "America/Chicago"]) {
    assert.equal(resolveZone(text), "America/Chicago", text);
    assert.equal(parseMessage(`gn 11pm ${text} !5`).zone, "America/Chicago", text);
  }
  assert.equal(resolveZone("new york time"), "America/New_York");
  assert.equal(resolveZone("us"), null);
  assert.match(timeZone(db, { user: { id: "1" }, arg: "blah" }).text, /don't know/);
  assert.equal(resolveZone("europe/london"), "Europe/London");
  assert.equal(suggestZones("tokyo")[0].value, "Asia/Tokyo");
  assert.ok(suggestZones("").length <= 25);
});

test("daylight saving nights use real elapsed time", () => {
  const { rows, night } = setup();
  night("2026-03-07T23:00", "2026-03-08T07:00");
  night("2026-10-31T23:00", "2026-11-01T07:00");
  assert.deepEqual(rows().map((r) => r.duration_minutes), ["420", "540"]);
});

test("sleep can be logged ahead of time", () => {
  const { db, send, rows, pick } = setup();
  const gn = send("2026-12-24T20:00", "gn 11pm today");
  assert.match(gn.text, /^🌙 11:00 PM\n.*ahead of time.*today, 1/s);
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-12-24T23:00"));
  assert.match(send("2026-12-24T20:01", "gm").text, /before your `gn`/);
  const gm = send("2026-12-24T20:02", "gm 7am tomorrow");
  assert.match(gm.text, /→ 7:00 AM, \*\*8h\*\*.*energetic were you today/s);
  assert.equal(pick(gm, "6").choices, undefined); // no question about a morning that hasn't come
  assert.match(send("2026-12-25T07:30", "!8").text, /`gm`/);
  assert.deepEqual(rows().map((r) => [r.duration_minutes, r.evening_energy, r.morning_energy, r.bed_time_source, r.wake_time_source]),
    [["480", "6", "8", "predicted", "predicted"]]);
  assert.match(send("2026-12-24T23:30", "gn").text, /overlaps/);

  // Going to bed now with a planned wake-up.
  send("2026-12-25T23:00", "gn !5");
  assert.match(send("2026-12-25T23:00", "gm 7am tomorrow").text, /When you wake up/);

  // Going to bed later than planned asks to replace the plan.
  send("2026-12-26T20:00", "gn 11pm tonight !5");
  const later = send("2026-12-26T23:40", "gn !5");
  assert.match(later.text, /Replace it with/);
  assert.doesNotMatch(later.text, /forgot/);
  pick(later, "Replace it");
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-12-26T23:40"));

  // Too far off to rate.
  assert.equal(setup().send("2026-12-24T12:00", "gn 11pm tomorrow").choices, undefined);
});

test("gm nap ends a nap, and asks if the gn wasn't marked as one", () => {
  const { db, send, rows, pick } = setup();
  send("2026-01-10T13:00", "gn nap");
  assert.match(send("2026-01-10T14:00", "gm nap").text, /^😴 1:00 PM → 2:00 PM, \*\*1h\*\*$/);

  send("2026-01-10T15:00", "gn !5");
  const ask = send("2026-01-10T16:00", "gm nap");
  assert.match(ask.text, /Was it a nap/);
  assert.ok(db.getOpenSleep("1"));
  assert.equal(pick(ask, "Yes, a nap").choices, undefined);

  send("2026-01-10T23:00", "gn !5");
  assert.match(pick(send("2026-01-11T07:00", "gm nap"), "No, a night's sleep").text, /do you feel now/);
  assert.deepEqual(rows().map((r) => [r.type, r.duration_minutes]), [["nap", "60"], ["nap", "60"], ["sleep", "480"]]);
  // Taking back the gm also takes back the change to a nap.
  db.resetLast("1"); db.resetLast("1"); db.resetLast("1");
  assert.deepEqual([db.getOpenSleep("1").type, db.getOpenSleep("1").bed_ms], ["sleep", at("2026-01-10T15:00")]);
});

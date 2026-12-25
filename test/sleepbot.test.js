const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");
const { initDb } = require("../src/db");
const { parseMessage } = require("../src/parse");
const { handleRequest, handleZone, handleHistory, handleDelete } = require("../src/checkin");
const { parseClock, resolveZone, suggestZones } = require("../src/time");
const { resolveDate } = require("../src/dates");
const { buildCsv } = require("../src/export");
const { buildWeeklySummary } = require("../src/summary");
const { buildSlashCommands, handleInteraction } = require("../src/slash");
const { handleMessage } = require("../src/text");
const { HELP } = require("../src/commands");

const PT = "America/Los_Angeles";
const at = (text, zone = PT) => DateTime.fromISO(text, { zone }).toMillis();

function setup() {
  const db = initDb(":memory:");
  const send = (when, text, userId = "1") => {
    const parsed = parseMessage(text);
    if (!parsed) return null;
    const nowMs = typeof when === "string" ? at(when) : when;
    return handleRequest(db, { ...parsed, userId, username: `user${userId}`, nowMs, label: text });
  };
  // Like send, but answers 5 whenever the bot asks for a rating.
  const say = (when, text, userId = "1") => {
    let reply = send(when, text, userId);
    while (reply?.choices?.length >= 10) reply = pick(reply, "5");
    return reply;
  };
  const rows = () => {
    const [head, ...lines] = buildCsv(db.completedSleeps()).trim().split("\n");
    return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [head.split(",")[i], v])));
  };
  // Logs a finished night: night("2026-01-09T23:00", "2026-01-10T07:00")
  const night = (bed, wake, userId) => { say(bed, "gn", userId); say(wake, "gm", userId); };
  const pick = (reply, label) => {
    const c = reply.choices.find((x) => x.label === label);
    return c.request ? handleRequest(db, c.request) : { text: c.text };
  };
  return { db, send, say, rows, night, pick };
}

test("clock times are clear, ambiguous, or rejected", () => {
  assert.deepEqual(parseClock("12am"), { hour: 0, minute: 0 });
  assert.deepEqual(parseClock("12:30 PM"), { hour: 12, minute: 30 });
  assert.deepEqual(parseClock("21:15"), { hour: 21, minute: 15 });
  assert.deepEqual(parseClock("0:30"), { hour: 0, minute: 30 });
  assert.equal(parseClock("8:54").ambiguous, true);
  assert.equal(parseClock("12:00").ambiguous, true);
  for (const bad of ["25:00", "13pm", "0am", "9:75am", "soon"]) assert.equal(parseClock(bad), null);
});

test("extras work in any order, with or without parentheses", () => {
  const want = { kind: "GN", nap: true, rating: 7, note: "long day", zone: "America/New_York", clock: { hour: 23, minute: 0 }, date: null, userParam: null };
  for (const text of [
    'gn nap (11pm ET) !7 "long day"',
    "gn !7 “long day” 11 PM est nap",
    'Good Night "long day" (11pm) eastern !7 NAP',
    'gn !7(11pm)ET nap "long day"',
  ]) assert.deepEqual(parseMessage(text), want, text);
  assert.equal(parseMessage("gn <@123> !7 (11pm)").userParam, "<@123>");
  assert.equal(parseMessage("gn user:bob 11pm").userParam, "bob");
});

test("chat is ignored, but a garbled command is never silently dropped", () => {
  for (const text of ["hello", "good morning everyone", "nightmare", "gnome", "!5 is a lot", "night owls unite", "slept 11pm - 7am", "good morning everyone, happy monday", "good morning chicago"]) {
    assert.equal(parseMessage(text), null, text);
  }
  for (const text of ["gn", "gn!!", "gn 🌙", "goodnight <:zzz:123>", "GM ☀️"]) assert.ok(["GN", "GM"].includes(parseMessage(text)?.kind), text);
  for (const text of ["gn banana", "gn !11", "gn !0", "gn 11pm 7am", "gn 25:00", "gn 11pm - 7am", "gn 11pm IST", "gn dec 20", "gn 11pm feb 30", "gn 11pm 20/12", "gn 11pm 8 dec 20", "gn 11pm dec 20 dec 21", "gn 11pm 8/10", "good night 11pm banana"]) {
    assert.equal(parseMessage(text)?.kind, "ERROR", text);
  }
});

test("missing am/pm always asks, whatever time of day it is", () => {
  for (const when of ["2026-01-10T02:50", "2026-01-10T09:30", "2026-01-10T14:50", "2026-01-10T15:00", "2026-01-10T22:00"]) {
    const { db, say, pick } = setup();
    const reply = say(when, "gn (8:54)");
    assert.deepEqual(reply.choices.map((c) => c.label), ["8:54 AM", "8:54 PM"]);
    assert.equal(db.openSleep("1"), null);
    pick(reply, "8:54 PM");
    const { bed_ms } = db.openSleep("1");
    assert.equal(DateTime.fromMillis(bed_ms, { zone: PT }).toFormat("HH:mm"), "20:54");
    assert.ok(bed_ms <= at(when));
  }
});

test("without a date, typed times mean the last time that happened", () => {
  for (const when of ["2026-01-10T10:00", "2026-01-10T11:30", "2026-01-10T21:59"]) {
    const { db, say } = setup();
    say(when, "gn 11pm");
    assert.equal(db.openSleep("1").bed_ms, at("2026-01-09T23:00"));
  }
  const { db, say } = setup();
  for (const [when, text, labels] of [
    ["2026-01-10T22:55", "gn 11pm", ["Fri Jan 9, 11:00 PM PT", "Sat Jan 10, 11:00 PM PT"]],
    ["2026-01-10T23:59", "gn 12am", ["Sat Jan 10, 12:00 AM PT", "Sun Jan 11, 12:00 AM PT"]],
  ]) {
    const { db, say, pick } = setup();
    const ask = say(when, text);
    assert.deepEqual(ask.choices.map((c) => c.label), labels);
    assert.equal(db.openSleep("1"), null);
    pick(ask, labels[1]);
    assert.equal(db.openSleep("1").bed_zone_flagged, 0);
    assert.ok(db.openSleep("1").bed_ms > at(when));
  }
});

test("a full night, and gm (11:30am) is not 30 minutes", () => {
  const { say, rows } = setup();
  say("2026-01-09T23:00", "gn !6");
  assert.match(say("2026-01-10T12:00", "gm 11:30am !8").text, /Fri Jan 9, 11:00 PM → Sat Jan 10, 11:30 AM PT, \*\*12h 30m\*\*/);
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
  assert.equal(db.openSleep("1").bed_ms, at("2026-01-10T01:00"));
});

test("a second gn asks before replacing", () => {
  const { db, say, rows, pick } = setup();
  say("2026-01-09T23:00", "gn");
  const ask = say("2026-01-10T23:30", "gn");
  assert.match(ask.text, /Fri Jan 9, 11:00 PM PT.*gm 7am jan 10/s);
  assert.equal(db.openSleep("1").bed_ms, at("2026-01-09T23:00"));

  // Cancel, finish the old night, then gn again.
  assert.match(pick(ask, "Cancel").text, /Kept/);
  say("2026-01-10T23:31", "gm 7am jan 10");
  assert.match(say("2026-01-10T23:32", "gn").text, /In bed/);
  assert.equal(rows()[0].duration_minutes, "480");

  // Replace, even if the button is pressed the next morning.
  const again = say("2026-01-11T00:30", "gn");
  pick(again, "Replace it");
  assert.equal(db.openSleep("1").bed_ms, at("2026-01-11T00:30"));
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

test("dates are read many ways", () => {
  const now = at("2026-12-24T15:00"); // a Thursday
  const day = (text, clock = "7am") => {
    const { date, clock: c } = parseMessage(`gm ${clock} ${text}`);
    const r = resolveDate(date, c, PT, now);
    return r.problem || DateTime.fromMillis(r.ms, { zone: PT }).toFormat("yyyy-MM-dd HH:mm");
  };
  for (const text of ["dec 20", "Dec. 20th", "december 20, 2026", "20 dec", "20th of December", "on the 20th", "12/20", "12/20/26", "12/20/2026",
    "12-20-2026", "2026-12-20", "2026/12/20", "sunday", "last sun", "4 days ago", "four days ago", "(dec 20)"]) {
    assert.equal(day(text), "2026-12-20 07:00", text);
  }
  assert.equal(day("today"), "2026-12-24 07:00");
  assert.equal(day("thursday"), "2026-12-24 07:00");
  assert.equal(day("last thursday"), "2026-12-17 07:00");
  assert.equal(day("thu", "11pm"), "2026-12-17 23:00");
  assert.equal(day("yesterday"), "2026-12-23 07:00");
  assert.equal(day("day before yesterday"), "2026-12-22 07:00");
  assert.equal(day("last night", "11pm"), "2026-12-23 23:00");
  assert.equal(day("last night", "1am"), "2026-12-24 01:00");
  assert.equal(day("a week ago"), "2026-12-17 07:00");
  assert.equal(day("the 31st"), "2026-10-31 07:00");
  assert.equal(day("dec 31 2025"), "2025-12-31 07:00");
  // Up to 48 hours ahead
  for (const text of ["dec 25", "12/25", "the 25th", "tomorrow", "tmrw"]) assert.equal(day(text), "2026-12-25 07:00", text);
  assert.equal(day("today", "11pm"), "2026-12-24 23:00");
  assert.equal(day("tonight", "11pm"), "2026-12-24 23:00");
  assert.equal(day("tonight", "1am"), "2026-12-25 01:00");
  assert.equal(day("tomorrow", "11:59pm"), "2026-12-25 23:59");
  assert.match(day("dec 27"), /more than 2 days away/);
  assert.match(day("jan 1"), /Jan 1 2027.*more than 2 days away/);
  assert.equal(day("friday"), "2026-12-18 07:00"); // weekdays are always the last one
  // Either order of time and date, including 24-hour times.
  assert.deepEqual(parseMessage("gn dec 20 21:15").clock, { hour: 21, minute: 15 });
  assert.deepEqual(parseMessage("gn 20 dec 21:15"), parseMessage("gn 21:15 dec 20"));
  assert.deepEqual(parseMessage("gn dec 20 at 11pm"), parseMessage("gn 11 pm on dec 20"));
  // In January, December means last month.
  const r = resolveDate(parseMessage("gn 11pm dec 30").date, { hour: 23, minute: 0 }, PT, at("2027-01-03T12:00"));
  assert.equal(r.ms, at("2026-12-30T23:00"));
});

test("several old days can be filled in without touching tonight", () => {
  const { db, say, rows } = setup();
  say("2026-12-24T01:00", "gn");
  assert.match(say("2026-12-24T12:00", "gn 11pm dec 20 ET").text, /gm 7am dec 21/);
  say("2026-12-24T12:01", "!4");
  assert.match(say("2026-12-24T12:02", "gm 7am dec 21 !9").text, /7:00 AM ET, \*\*8h\*\*/);
  say("2026-12-24T12:03", "gn 1am dec 22");
  say("2026-12-24T12:04", "gm 9am dec 22");
  say("2026-12-24T12:05", "gn 11pm dec 22");
  say("2026-12-24T12:06", "gm 7am dec 23");
  say("2026-12-24T12:07", "!3");
  assert.equal(db.openSleep("1").bed_ms, at("2026-12-24T01:00"));
  say("2026-12-24T12:08", "gm 9am");
  assert.deepEqual(rows().map((r) => [r.wake_date, r.duration_minutes, r.evening_energy, r.morning_energy]), [
    ["2026-12-21", "480", "4", "9"], ["2026-12-22", "480", "5", "5"], ["2026-12-23", "480", "5", "3"], ["2026-12-24", "480", "5", "5"],
  ]);
  assert.match(say("2026-12-24T12:09", "gm 7am dec 10").text, /no unfinished `gn`/);
});

test("a missing am/pm is still asked for when there's a date", () => {
  const { db, say, pick } = setup();
  pick(say("2026-12-24T12:00", "gn 8:54 yesterday"), "8:54 PM");
  assert.equal(db.openSleep("1").bed_ms, at("2026-12-23T20:54"));
});

test("history lists entries, delete removes one, undo restores it", () => {
  const { db, say, night } = setup();
  const list = (count) => handleHistory(db, { userId: "1", username: "user1", nowMs: at("2026-01-12T12:00"), count }).text;
  const del = (id, userId = "1") => handleDelete(db, { userId, nowMs: at("2026-01-12T12:00"), label: `!delete ${id}`, id }).text;
  assert.match(list(), /No entries/);
  night("2026-01-09T23:00", "2026-01-10T07:00");
  say("2026-01-11T23:00", 'gn "hi" !6');
  assert.match(list(), /2 of 2.*#2` Sun Jan 11, 11:00 PM PT → no `gm` yet · evening 6\/10 · "hi"\n`#1` Fri Jan 9.*8h/s);
  assert.match(list("99"), /1 to 20/);
  assert.match(list("x"), /1 to 20/);

  const before = list();
  assert.match(del("1", "2"), /no entry/);
  assert.match(del("banana"), /Which entry/);
  assert.match(del("#1"), /Deleted `#1` Fri Jan 9/);
  assert.match(list(), /1 of 1/);
  assert.equal(db.undo("1"), "!delete #1");
  assert.equal(list(), before);
  assert.equal(db.undo("1"), null);
  // Deleting can also be stepped through with reset and undo.
  del("2");
  const after = list();
  db.resetLast("1");
  assert.equal(list(), before);
  db.undo("1");
  assert.equal(list(), after);

  for (let d = 1; d <= 25; d++) {
    const m = String(d).padStart(2, "0");
    say(`2025-0${3}-${m}T01:00`, `gn America/Argentina/ComodRivadavia !10 "${"x".repeat(90)}"`);
    say(`2025-0${3}-${m}T09:00`, `gm !10 "${"y".repeat(90)}"`);
  }
  assert.ok(list("20").length < 2000);
  assert.match(list("20"), / · 2025 · /);
});

test("a lone rating goes to the latest gn or gm", () => {
  const { db, say } = setup();
  assert.match(say("2026-01-09T20:00", "!5").text, /no `gn` or `gm`/);
  say("2026-01-09T23:00", "gn");
  say("2026-01-09T23:01", "!4");
  say("2026-01-10T07:00", "gm");
  say("2026-01-10T07:01", "!9");
  const [s] = db.completedSleeps();
  assert.deepEqual([s.evening_rating, s.morning_rating], [4, 9]);
});

test("reset and undo step back and forward exactly", () => {
  const { db, send, pick } = setup();
  const states = [JSON.stringify(db.latestSleep("1"))];
  for (const [when, text, button] of [
    ["2026-01-08T23:00", "gn"], ["2026-01-09T23:00", 'gn "x"', "Replace it"], ["2026-01-09T23:01", "!4"], ["2026-01-10T07:00", "gm !3"], ["2026-01-10T07:01", "!9"],
  ]) {
    const reply = send(when, text);
    if (button) pick(reply, button);
    states.push(JSON.stringify([db.latestSleep("1"), db.countIncomplete()]));
  }
  const now = () => JSON.stringify([db.latestSleep("1"), db.countIncomplete()]);
  for (let i = 4; i >= 1; i--) { db.resetLast("1"); assert.equal(now(), states[i]); }
  assert.equal(db.resetLast("1"), "gn");
  assert.equal(db.latestSleep("1"), null);
  assert.equal(db.resetLast("1"), null);
  for (let i = 1; i <= 5; i++) { db.undo("1"); assert.equal(now(), states[i]); }
  assert.equal(db.undo("1"), null);
  db.resetLast("1");
  send("2026-01-10T08:00", "!2");
  assert.equal(db.undo("1"), null);
});

test("every row has a zone: Pacific by default, own default, or flagged once", () => {
  const { db, say, rows } = setup();
  say(at("2026-01-09T23:00", "America/Chicago"), "gn", "2");
  say(at("2026-01-10T07:00", "America/Chicago"), "gm", "2");
  db.seeUser("1", "user1");
  handleZone(db, "1", "CST");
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
  assert.match(handleZone(db, "1", "blah").text, /don't know/);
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

test("naps count toward the day but not longest/shortest, and skip rating prompts", () => {
  const { db, say, rows, night } = setup();
  night("2026-01-05T23:00", "2026-01-06T07:00");
  assert.doesNotMatch(say("2026-01-06T14:00", "gn nap").text, /energetic/);
  assert.doesNotMatch(say("2026-01-06T15:00", "gm").text, /energetic/);
  assert.deepEqual(rows().map((r) => r.type), ["sleep", "nap"]);
  const text = buildWeeklySummary(db.completedSleeps(), at("2026-01-12T09:00"), PT);
  assert.match(text, /<@1>: \*\*9h\*\* \(1 day, 1 nap\)/);
  assert.match(text, /Shortest sleep:\*\* 8h /);
  assert.match(text, /Jan 5 - Jan 11/);
  assert.match(buildWeeklySummary([], at("2026-01-12T09:00"), PT), /No completed/);
});

test("CSV escapes notes", () => {
  const { db, say } = setup();
  say("2026-01-09T23:00", 'gn "pset, then \'sleep\'\nfinally"');
  say("2026-01-10T07:00", "gm");
  assert.match(buildCsv(db.completedSleeps()), /,"pset, then 'sleep' finally",/);
});

test("everything saves without a rating, then the bot asks", () => {
  const { db, send, rows, pick } = setup();
  const ask = send("2026-01-09T23:00", 'gn "x"');
  assert.equal(db.openSleep("1").bed_ms, at("2026-01-09T23:00"));
  assert.match(ask.text, /energetic were you today/);
  assert.equal(ask.choices.length, 10);
  assert.equal(pick(ask, "4").text, '🌙 In bed: **Fri Jan 9, 11:00 PM PT** · 4/10 · "x"');

  const wake = send("2026-01-10T07:00", "gm");
  assert.equal(rows()[0].duration_minutes, "480");
  assert.match(wake.text, /do you feel now/); // last night was rated, so no reminder
  assert.match(pick(wake, "8").text, /evening 4\/10 · morning 8\/10$/);
  assert.deepEqual([rows()[0].evening_energy, rows()[0].morning_energy], ["4", "8"]);
});

test("an unrated night gets one reminder in the morning, then this morning's question", () => {
  const { send, rows, pick } = setup();
  const energy = (i) => [rows()[i].evening_energy, rows()[i].morning_energy];
  send("2026-01-09T23:00", "gn");
  const reminder = send("2026-01-10T07:00", "gm");
  assert.match(reminder.text, /Slept.*didn't rate last night.*yesterday/s);
  const morning = pick(reminder, "3");
  assert.match(morning.text, /do you feel now/);
  assert.equal(pick(morning, "8").choices, undefined);
  assert.deepEqual(energy(0), ["3", "8"]);

  // The same by typing.
  send("2026-01-10T23:00", "gn");
  send("2026-01-11T07:00", "gm");
  assert.match(send("2026-01-11T07:01", "!2").text, /for your `gn`.*do you feel now/s);
  assert.equal(send("2026-01-11T07:02", "!9").choices, undefined);
  assert.deepEqual(energy(1), ["2", "9"]);

  // gm already rated: only the reminder. Skipping it leaves it empty.
  send("2026-01-11T23:00", "gn");
  assert.equal(pick(send("2026-01-12T07:00", "gm !6"), "Skip").choices, undefined);
  assert.deepEqual(energy(2), ["", "6"]);

  // Skip still asks about the morning. Ignoring everything is fine too.
  send("2026-01-12T23:00", "gn");
  assert.match(pick(send("2026-01-13T07:00", "gm"), "Skip").text, /do you feel now/);
  send("2026-01-13T23:00", "gn");
  send("2026-01-14T07:00", "gm");
  assert.deepEqual([energy(3), energy(4)], [["", ""], ["", ""]]);
});

test("older nights offer ratings but never remind", () => {
  const { send, rows, pick } = setup();
  const gn = send("2026-12-24T12:00", "gn 11pm dec 20");
  assert.match(gn.text, /that day.*Optional/s);
  assert.equal(gn.choices.length, 11);
  const gm = send("2026-12-24T12:01", "gm 7am dec 21");
  assert.match(gm.text, /when you woke up.*Optional/s);
  assert.doesNotMatch(gm.text, /didn't rate/);
  assert.equal(pick(gm, "Skip").choices, undefined);
  assert.equal(rows()[0].duration_minutes, "480");
  assert.equal(pick(gn, "7").choices, undefined); // the old button still rates the right field
  assert.deepEqual([rows()[0].evening_energy, rows()[0].morning_energy], ["7", ""]);

  // Last night typed the next day still counts as last night.
  send("2026-12-24T12:02", "gn 11pm");
  assert.match(send("2026-12-24T12:03", "gm 7am").text, /didn't rate last night/);
});

test("sleep can be logged ahead of time", () => {
  const { db, send, rows, pick } = setup();
  const gn = send("2026-12-24T20:00", "gn 11pm today");
  assert.match(gn.text, /Thu Dec 24, 11:00 PM PT.*ahead of time.*today, 1/s);
  assert.match(send("2026-12-24T20:01", "gm").text, /before your `gn`/);
  const gm = send("2026-12-24T20:02", "gm 7am tomorrow");
  assert.match(gm.text, /→ Fri Dec 25, 7:00 AM PT, \*\*8h\*\*.*energetic were you today/s);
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
  assert.equal(db.openSleep("1").bed_ms, at("2026-12-26T23:40"));

  // Too far off to rate.
  assert.equal(setup().send("2026-12-24T12:00", "gn 11pm tomorrow").choices, undefined);
});

test("rating an old entry by button doesn't change which one is latest", () => {
  const { db, send, pick } = setup();
  const old = send("2026-01-09T23:00", "gn");
  send("2026-01-10T07:00", "gm !5");
  send("2026-01-10T23:00", "gn !5");
  pick(old, "2");
  send("2026-01-10T23:05", "!9");
  assert.equal(db.openSleep("1").evening_rating, 9);
  assert.equal(db.getSleep("1", 1).evening_rating, 2);
  handleDelete(db, { userId: "1", nowMs: 0, label: "x", id: 1 });
  assert.match(pick(old, "3").text, /deleted/);
});

test("gm nap ends a nap, and asks if the gn wasn't marked as one", () => {
  const { db, send, rows, pick } = setup();
  send("2026-01-10T13:00", "gn nap");
  assert.match(send("2026-01-10T14:00", "gm nap").text, /^😴 Nap: /);

  send("2026-01-10T15:00", "gn !5");
  const ask = send("2026-01-10T16:00", "gm nap");
  assert.match(ask.text, /Was it a nap/);
  assert.ok(db.openSleep("1"));
  assert.equal(pick(ask, "Yes, a nap").choices, undefined);

  send("2026-01-10T23:00", "gn !5");
  assert.match(pick(send("2026-01-11T07:00", "gm nap"), "No, a night's sleep").text, /do you feel now/);
  assert.deepEqual(rows().map((r) => [r.type, r.duration_minutes]), [["nap", "60"], ["nap", "60"], ["sleep", "480"]]);
  // Taking back the gm also takes back the change to a nap.
  db.resetLast("1"); db.resetLast("1"); db.resetLast("1");
  assert.deepEqual([db.openSleep("1").type, db.openSleep("1").bed_ms], ["sleep", at("2026-01-10T15:00")]);
});

test("naps take a rating but never need one", () => {
  const { send, rows } = setup();
  send("2026-01-10T13:00", 'gn !8 nap "yummy lunch"');
  send("2026-01-10T14:00", "gm");
  send("2026-01-10T16:00", "gn nap");
  send("2026-01-10T17:00", "gm !6");
  send("2026-01-10T17:01", "!7");
  assert.deepEqual(rows().map((r) => [r.type, r.evening_energy, r.morning_energy]), [["nap", "8", ""], ["nap", "", "7"]]);
});

test("every example in the help text works", () => {
  for (const [, text] of HELP.matchAll(/`(g[nm] [^`]+)`/g)) assert.ok(["GN", "GM"].includes(parseMessage(text).kind), text);
  assert.equal(resolveZone("EST"), "America/New_York");
});

// ---------- Discord wiring, with stand-ins for Discord's objects ----------

const context = (db) => ({
  db, adminUserId: "99", channelId: "c",
  client: { users: { fetch: async (id) => ({ id, username: `user${id}` }) } },
});
async function chat(db, userId, content, nowMs = Date.now()) {
  const out = [];
  await handleMessage({
    content, createdTimestamp: nowMs, guild: null,
    author: { id: userId, username: `user${userId}`, send: async (m) => out.push(m) },
    reply: async (m) => out.push(m),
  }, context(db));
  return out;
}

test("text commands and admin targeting", async () => {
  const { db } = setup();
  await chat(db, "99", "gn <@7> !7");
  assert.equal(db.openSleep("7").evening_rating, 7);
  assert.match((await chat(db, "1", "gn <@7>"))[0].content, /not the admin/);
  assert.match((await chat(db, "99", "!reset last <@7>"))[0].content, /Took back/);
  assert.equal(db.openSleep("7"), null);
  assert.match((await chat(db, "99", "!undo <@7>"))[0].content, /Reversed/);
  await chat(db, "1", "!tz CT");
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.match((await chat(db, "1", "!reset all"))[0].content, /Only the admin/);
  await chat(db, "1", "gn 1am 3 days ago !5");
  await chat(db, "1", "gm 2am 3 days ago !5");
  assert.match((await chat(db, "1", "!history"))[0].content, /1h/);
  assert.match((await chat(db, "1", "!delete 999"))[0].content, /no entry/);
  await chat(db, "5", "gn !5");
  await chat(db, "5", `gm ${DateTime.now().setZone(PT).plus({ hours: 3 }).toFormat("h:mma yyyy-MM-dd")}`);
  const [dm, note] = await chat(db, "1", "!export");
  assert.match(dm.content, /^1 completed.*1 still in the future/);
  assert.equal(dm.files[0].name, "sleep.csv");
  assert.match(note.content, /DM/);
  await chat(db, "99", "!reset all");
  assert.equal(db.openSleep("7"), null);
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.ok(HELP.length < 2000);
});

test("am/pm buttons only work once, for the person asked", async () => {
  const { db } = setup();
  const [{ components }] = await chat(db, "1", "gn 8:54 !5", at("2026-01-10T12:00"));
  const customId = components[0].toJSON().components[1].custom_id;
  const press = async (id) => {
    const out = {};
    await handleInteraction({
      customId, user: { id }, isAutocomplete: () => false, isButton: () => true,
      reply: async (m) => { out.reply = m; }, update: async (m) => { out.update = m; },
    }, context(db));
    return out;
  };
  assert.match((await press("2")).reply.content, /Only the person/);
  assert.match((await press("1")).update.content, /Fri Jan 9, 8:54 PM PT/);
  assert.match((await press("1")).update.content, /no longer work/);
});

test("rating buttons are laid out in rows Discord accepts", async () => {
  const { db } = setup();
  const [{ components }] = await chat(db, "1", "gn");
  assert.deepEqual(components.map((r) => r.toJSON().components.length), [5, 5]);
});

test("slash commands are valid and follow the same rules", async () => {
  const { db } = setup();
  assert.equal(buildSlashCommands().map((c) => c.toJSON()).length, 10);
  const run = async (commandName, opts, when, userId = "1") => {
    let out;
    const get = (k) => opts[k] ?? null;
    await handleInteraction({
      commandName, channelId: "c", user: { id: userId, username: `user${userId}` }, guild: null, createdTimestamp: at(when),
      isAutocomplete: () => false, isButton: () => false, isChatInputCommand: () => true,
      options: { getString: get, getInteger: get, getBoolean: get, getUser: get, data: Object.entries(opts).map(([name, value]) => ({ name, value })) },
      reply: async (m) => { out = typeof m === "string" ? m : m.content; },
    }, context(db));
    return out;
  };
  assert.match(await run("gn", { time: "11pm", timezone: "ET", nap: true, note: "hi" }, "2026-01-10T12:00"), /Nap started: \*\*Fri Jan 9, 11:00 PM ET\*\* · "hi"/);
  assert.match(await run("gm", {}, "2026-01-10T12:00"), /ET, \*\*16h\*\*/);
  assert.match(await run("gn", { time: "8:54" }, "2026-01-10T22:00"), /8:54 AM\*\* or/);
  assert.match(await run("gn", { time: "11pm", date: "Jan 5, 2026", rating: 5 }, "2026-01-11T09:00"), /Mon Jan 5, 11:00 PM PT/);
  assert.match(await run("gm", { time: "7am", date: "the 6th", rating: 5 }, "2026-01-11T09:00"), /8h/);
  assert.match(await run("gn", { date: "jan 5" }, "2026-01-11T09:00"), /Add the time/);
  assert.match(await run("gn", { time: "11pm", date: "blah" }, "2026-01-11T09:00"), /as a date/);
  assert.match(await run("history", {}, "2026-01-11T09:00"), /2 of 2/);
  assert.match(await run("delete", { number: 2 }, "2026-01-11T09:00"), /Deleted `#2`/);
  assert.match(await run("undo", {}, "2026-01-11T09:00"), /Reversed/);
  assert.match(await run("gn", { user: { id: "7" } }, "2026-01-11T09:00"), /Only the admin/);
  assert.match(await run("reset", {}, "2026-01-11T09:00"), /Took back: `\/gm time:7am/);
});

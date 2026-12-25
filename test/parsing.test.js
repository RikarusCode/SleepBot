const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");
const { parseClock } = require("../src/core/time");
const { parseMessage } = require("../src/core/parse");
const { resolveDate } = require("../src/core/dates");
const { resolveZone } = require("../src/core/zones");
const { HELP } = require("../src/discord/commands");
const { PT, at } = require("./helpers");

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

test("every example in the help text works", () => {
  for (const [, text] of HELP.matchAll(/`(g[nm] [^`]+)`/g)) assert.ok(["GN", "GM"].includes(parseMessage(text).kind), text);
  assert.equal(resolveZone("EST"), "America/New_York");
});

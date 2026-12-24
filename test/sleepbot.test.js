const test = require("node:test");
const assert = require("node:assert/strict");
const { DateTime } = require("luxon");
const { initDb } = require("../src/db");
const { parseMessage } = require("../src/parse");
const { handleRequest, handleZone } = require("../src/checkin");
const { parseClock, resolveZone, suggestZones } = require("../src/time");
const { buildCsv } = require("../src/export");
const { buildWeeklySummary } = require("../src/summary");
const { buildSlashCommands, handleInteraction } = require("../src/slash");
const { handleMessage } = require("../src/text");
const { HELP } = require("../src/commands");

const PT = "America/Los_Angeles";
const at = (text, zone = PT) => DateTime.fromISO(text, { zone }).toMillis();

function setup() {
  const db = initDb(":memory:");
  const say = (when, text, userId = "1") => {
    const parsed = parseMessage(text);
    if (!parsed) return null;
    const nowMs = typeof when === "string" ? at(when) : when;
    return handleRequest(db, { ...parsed, userId, username: `user${userId}`, nowMs, label: text });
  };
  const rows = () => {
    const [head, ...lines] = buildCsv(db.completedSleeps()).trim().split("\n");
    return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [head.split(",")[i], v])));
  };
  return { db, say, rows };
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
  const want = { kind: "GN", nap: true, rating: 7, note: "long day", zone: "America/New_York", clock: { hour: 23, minute: 0 }, userParam: null };
  for (const text of [
    'gn nap (11pm ET) !7 "long day"',
    "gn !7 “long day” 11 PM est nap",
    'Good Night "long day" (11pm) eastern !7 NAP',
    'gn !7(11pm)ET nap "long day"',
  ]) assert.deepEqual(parseMessage(text), want, text);
  assert.equal(parseMessage("gn <@123> !7 (11pm)").userParam, "<@123>");
  assert.equal(parseMessage("gn user:bob 11pm").userParam, "bob");
  assert.equal(parseMessage("slept 11pm–7am").kind, "SLEPT");
  assert.equal(parseMessage("slept from-ish").kind, "ERROR");
});

test("chat is ignored, but a garbled command is never silently dropped", () => {
  for (const text of ["hello", "good morning everyone", "nightmare", "gnome", "!5 is a lot", "night owls unite", "slept badly".replace("slept", "sleep")]) {
    assert.equal(parseMessage(text), null, text);
  }
  for (const text of ["gn", "gn!!", "gn 🌙", "goodnight <:zzz:123>", "GM ☀️"]) assert.ok(["GN", "GM"].includes(parseMessage(text)?.kind), text);
  for (const text of ["gn banana", "gn !11", "gn !0", "gm nap", "gn 11pm 7am", "gn 25:00", "slept 11 - 7", "slept 11pm", "gn 11pm IST", "good night 11pm banana"]) {
    assert.equal(parseMessage(text)?.kind, "ERROR", text);
  }
});

test("missing am/pm always asks, whatever time of day it is", () => {
  for (const when of ["2026-01-10T02:50", "2026-01-10T09:30", "2026-01-10T14:50", "2026-01-10T15:00", "2026-01-10T22:00"]) {
    const { db, say } = setup();
    const reply = say(when, "gn (8:54)");
    assert.deepEqual(reply.choices.map((c) => c.label), ["8:54 AM", "8:54 PM"]);
    assert.equal(db.openSleep("1"), null);
    handleRequest(db, reply.choices[1].request);
    const { bed_ms } = db.openSleep("1");
    assert.equal(DateTime.fromMillis(bed_ms, { zone: PT }).toFormat("HH:mm"), "20:54");
    assert.ok(bed_ms <= at(when));
  }
});

test("typed times mean the last time that happened, never the future", () => {
  for (const when of ["2026-01-10T10:00", "2026-01-10T11:30", "2026-01-10T21:59"]) {
    const { db, say } = setup();
    say(when, "gn 11pm");
    assert.equal(db.openSleep("1").bed_ms, at("2026-01-09T23:00"));
  }
  const { db, say } = setup();
  assert.match(say("2026-01-10T22:55", "gn 11pm").text, /hasn't happened yet/);
  assert.match(say("2026-01-10T23:59", "gn 12am").text, /hasn't happened yet/);
  assert.equal(db.openSleep("1"), null);
});

test("a full night, and gm (11:30am) is not 30 minutes", () => {
  const { say, rows } = setup();
  say("2026-01-09T23:00", "gn !6");
  assert.match(say("2026-01-10T12:00", "gm 11:30am !8").text, /11:00 PM → 11:30 AM PT, \*\*12h 30m\*\*/);
  const [r] = rows();
  assert.equal(r.duration_minutes, "750");
  assert.equal(r.bed_time_local, "2026-01-09 23:00:00");
  assert.equal(r.bed_time_utc, "2026-01-10T07:00:00Z");
  assert.equal(r.bed_hour_from_midnight, "-1");
  assert.equal(r.wake_hour, "11.5");
  assert.equal(r.wake_date, "2026-01-10");
  assert.equal(r.wake_weekday, "Saturday");
  assert.deepEqual([r.evening_energy, r.morning_energy], ["6", "8"]);
  assert.deepEqual([r.bed_time_was_typed, r.wake_time_was_typed], ["false", "true"]);
});

test("gm refuses instead of guessing", () => {
  const { db, say } = setup();
  assert.match(say("2026-01-10T07:00", "gm").text, /don't have a `gn`/);
  say("2026-01-10T01:00", "gn");
  assert.match(say("2026-01-10T07:00", "gm 12:30am").text, /before your `gn`/);
  assert.match(say("2026-01-11T09:00", "gm").text, /over 24 hours/);
  assert.equal(db.openSleep("1").bed_ms, at("2026-01-10T01:00"));
});

test("a second gn replaces an unfinished one right away", () => {
  const { db, say, rows } = setup();
  say("2026-01-09T23:00", "gn");
  assert.match(say("2026-01-10T23:30", "gn").text, /marked incomplete/);
  say("2026-01-11T07:30", "gm");
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].duration_minutes, "480");
  assert.equal(db.countIncomplete(), 1);
});

test("overlapping sleep is refused", () => {
  const { say, rows } = setup();
  say("2026-01-10T09:00", "slept 11pm - 7am");
  assert.match(say("2026-01-10T09:05", "slept 10pm - 6am").text, /overlaps/);
  assert.match(say("2026-01-10T09:05", "gn 3am").text, /overlaps/);
  assert.equal(rows().length, 1);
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
  const { db, say } = setup();
  const states = [JSON.stringify(db.latestSleep("1"))];
  for (const [when, text] of [
    ["2026-01-08T23:00", "gn"], ["2026-01-09T23:00", 'gn "x"'], ["2026-01-09T23:01", "!4"], ["2026-01-10T07:00", "gm !3"], ["2026-01-10T07:01", "!9"],
  ]) {
    say(when, text);
    states.push(JSON.stringify([db.latestSleep("1"), db.countIncomplete()]));
  }
  const now = () => JSON.stringify([db.latestSleep("1"), db.countIncomplete()]);
  for (let i = 4; i >= 1; i--) { db.resetLast("1"); assert.equal(now(), states[i]); }
  assert.equal(db.resetLast("1"), "gn");
  assert.equal(db.latestSleep("1"), null);
  assert.equal(db.resetLast("1"), null);
  for (let i = 1; i <= 5; i++) { db.undoReset("1"); assert.equal(now(), states[i]); }
  assert.equal(db.undoReset("1"), null);
  db.resetLast("1");
  say("2026-01-10T08:00", "!2");
  assert.equal(db.undoReset("1"), null);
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
  assert.match(handleZone(db, "1", "blah").text, /don't know/);
  assert.equal(resolveZone("europe/london"), "Europe/London");
  assert.equal(suggestZones("tokyo")[0].value, "Asia/Tokyo");
  assert.ok(suggestZones("").length <= 25);
});

test("daylight saving nights use real elapsed time", () => {
  const { say, rows } = setup();
  say("2026-03-08T09:00", "slept 11pm - 7am");
  say("2026-11-01T09:00", "slept 11pm - 7am");
  assert.deepEqual(rows().map((r) => r.duration_minutes), ["420", "540"]);
});

test("naps count toward the day but not longest/shortest, and skip rating prompts", () => {
  const { db, say, rows } = setup();
  say("2026-01-06T09:00", "slept 11pm - 7am");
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
  assert.match((await chat(db, "99", "!reset last <@7>"))[0].content, /Removed/);
  assert.equal(db.openSleep("7"), null);
  assert.match((await chat(db, "99", "!undo <@7>"))[0].content, /Brought back/);
  await chat(db, "1", "!tz CT");
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.match((await chat(db, "1", "!reset all"))[0].content, /Only the admin/);
  await chat(db, "1", "slept 1am - 2am");
  const [dm, note] = await chat(db, "1", "!export");
  assert.equal(dm.files[0].name, "sleep.csv");
  assert.match(note.content, /DM/);
  await chat(db, "99", "!reset all");
  assert.equal(db.openSleep("7"), null);
  assert.equal(db.getZone("1"), "America/Chicago");
  assert.ok(HELP.length < 2000);
});

test("am/pm buttons only work once, for the person asked", async () => {
  const { db } = setup();
  const [{ components }] = await chat(db, "1", "gn 8:54", at("2026-01-10T12:00"));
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
  assert.match((await press("1")).update.content, /expired/);
});

test("slash commands are valid and follow the same rules", async () => {
  const { db } = setup();
  assert.equal(buildSlashCommands().map((c) => c.toJSON()).length, 9);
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
  assert.match(await run("slept", { from: "11", to: "7am" }, "2026-01-11T09:00"), /am or pm/);
  assert.match(await run("gn", { user: { id: "7" } }, "2026-01-11T09:00"), /Only the admin/);
  assert.match(await run("reset", {}, "2026-01-11T09:00"), /Removed: `\/gm`/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { deleteEntry } = require("../src/core/entries");
const { PT, at, setup } = require("./helpers");

test("a lone rating goes to the latest gn or gm", () => {
  const { db, say } = setup();
  assert.match(say("2026-01-09T20:00", "!5").text, /no `gn` or `gm`/);
  say("2026-01-09T23:00", "gn");
  say("2026-01-09T23:01", "!4");
  say("2026-01-10T07:00", "gm");
  say("2026-01-10T07:01", "!9");
  const [s] = db.getCompletedSleeps();
  assert.deepEqual([s.evening_rating, s.morning_rating], [4, 9]);
});

test("everything saves without a rating, then the bot asks", () => {
  const { db, send, rows, pick } = setup();
  const ask = send("2026-01-09T23:00", 'gn "x"');
  assert.equal(db.getOpenSleep("1").bed_ms, at("2026-01-09T23:00"));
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

test("rating an old entry by button doesn't change which one is latest", () => {
  const { db, send, pick } = setup();
  const old = send("2026-01-09T23:00", "gn");
  send("2026-01-10T07:00", "gm !5");
  send("2026-01-10T23:00", "gn !5");
  pick(old, "2");
  send("2026-01-10T23:05", "!9");
  assert.equal(db.getOpenSleep("1").evening_rating, 9);
  assert.equal(db.getSleep("1", 1).evening_rating, 2);
  deleteEntry(db, { user: { id: "1" }, nowMs: 0, label: "x", arg: "1" });
  assert.match(pick(old, "3").text, /deleted/);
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

test("a rating button still works after its gm was taken back", () => {
  const { db, send, pick } = setup();
  send("2026-01-09T23:00", "gn !5");
  const ask = send("2026-01-10T07:00", "gm");
  db.resetLast("1");
  assert.match(pick(ask, "8").text, /In bed/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { showHistory, deleteEntry, resetLast, undo } = require("../src/core/entries");
const { PT, at, setup } = require("./helpers");

test("history lists entries, delete removes one, undo restores it", () => {
  const { db, say, night } = setup();
  const nowMs = at("2026-01-12T12:00");
  const list = (arg = "") => showHistory(db, { user: { id: "1", username: "user1" }, nowMs, arg }).text;
  const del = (arg, userId = "1") => deleteEntry(db, { user: { id: userId }, nowMs, label: `!delete ${arg}`, arg }).text;
  assert.match(list(), /No entries/);
  night("2026-01-09T23:00", "2026-01-10T07:00");
  say("2026-01-11T23:00", 'gn "hi" !6');
  assert.match(list(), /2 of 2.*#2` Sun Jan 11, 11:00 PM PT → no `gm` yet · evening 6\/10 · "hi"\n`#1` Fri Jan 9.*8h/s);
  assert.match(list("99"), /1 to 20/);
  assert.match(list("x"), /1 to 20/);
  assert.match(list("5.5"), /1 to 20/);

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
    say(`2025-03-${m}T01:00`, `gn America/Argentina/ComodRivadavia !10 "${"x".repeat(90)}"`);
    say(`2025-03-${m}T09:00`, `gm !10 "${"y".repeat(90)}"`);
  }
  assert.ok(list("20").length < 2000);
  assert.match(list("20"), / · 2025 · /);
});

test("reset and undo step back and forward exactly", () => {
  const { db, send, pick } = setup();
  const states = [JSON.stringify(db.getLatestSleep("1"))];
  for (const [when, text, button] of [
    ["2026-01-08T23:00", "gn"], ["2026-01-09T23:00", 'gn "x"', "Replace it"], ["2026-01-09T23:01", "!4"], ["2026-01-10T07:00", "gm !3"], ["2026-01-10T07:01", "!9"],
  ]) {
    const reply = send(when, text);
    if (button) pick(reply, button);
    states.push(JSON.stringify([db.getLatestSleep("1"), db.countIncomplete()]));
  }
  const now = () => JSON.stringify([db.getLatestSleep("1"), db.countIncomplete()]);
  for (let i = 4; i >= 1; i--) { db.resetLast("1"); assert.equal(now(), states[i]); }
  assert.equal(db.resetLast("1"), "gn");
  assert.equal(db.getLatestSleep("1"), null);
  assert.equal(db.resetLast("1"), null);
  for (let i = 1; i <= 5; i++) { db.undo("1"); assert.equal(now(), states[i]); }
  assert.equal(db.undo("1"), null);
  db.resetLast("1");
  send("2026-01-10T08:00", "!2");
  assert.equal(db.undo("1"), null);
});

test("undo drops a question about an entry that's gone again", () => {
  const { db, send } = setup();
  const user = { id: "1", username: "user1" };
  send("2026-01-09T23:00", "gn");
  resetLast(db, { user });
  db.setQuestion("1", { sleepId: 1, field: "evening_rating", older: false });
  undo(db, { user });
  assert.equal(db.getQuestion("1"), null);
});

test("history numbers start at 1 for each person and have no gaps", () => {
  const { db, say, night } = setup();
  const call = (userId, arg = "") => ({ user: { id: userId, username: "u" }, nowMs: at("2026-01-12T12:00"), label: "x", arg });
  const numbers = (userId = "1") => [...showHistory(db, call(userId)).text.matchAll(/^`#(\d+)` \w+ (\w+ \d+)/gm)].map((m) => `${m[1]} ${m[2]}`);

  // Entries by someone else, and ones taken back, don't use up numbers.
  night("2026-01-05T23:00", "2026-01-06T07:00", "2");
  say("2026-01-06T22:00", "gn");
  resetLast(db, call("1"));
  say("2026-01-06T23:00", "gn");
  assert.deepEqual(numbers(), ["1 Jan 6"]);
  say("2026-01-07T07:00", "gm");
  night("2026-01-07T23:00", "2026-01-08T07:00");
  night("2026-01-08T23:00", "2026-01-09T07:00");

  // An older night slots in by date.
  say("2026-01-09T12:00", "gn 11pm jan 4");
  assert.deepEqual(numbers(), ["4 Jan 8", "3 Jan 7", "2 Jan 6", "1 Jan 4"]);
  assert.match(say("2026-01-09T12:01", "gn 1am jan 8").text, /overlaps `#3`.*!delete 3/);

  assert.match(deleteEntry(db, call("1", "2")).text, /Deleted `#2` Tue Jan 6.*moved down/s);
  assert.deepEqual(numbers(), ["3 Jan 8", "2 Jan 7", "1 Jan 4"]);
  assert.doesNotMatch(deleteEntry(db, call("1", "3")).text, /moved down/);
  undo(db, call("1"));
  undo(db, call("1"));
  assert.deepEqual(numbers(), ["4 Jan 8", "3 Jan 7", "2 Jan 6", "1 Jan 4"]);
  for (const missing of ["0", "5"]) assert.match(deleteEntry(db, call("1", missing)).text, /no entry/);
  assert.deepEqual(numbers("2"), ["1 Jan 5"]);
});

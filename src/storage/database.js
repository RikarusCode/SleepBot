// All reads and writes. Every change to a sleep goes through recordChange,
// which is what makes reset and undo work.
const Database = require("better-sqlite3");
const { applySchema } = require("./schema");

const SLEEP_COLUMNS = [
  "id",
  "user_id",
  "type",
  "status",
  "bed_ms",
  "bed_zone",
  "bed_zone_flagged",
  "bed_typed",
  "wake_ms",
  "wake_zone",
  "wake_typed",
  "evening_rating",
  "morning_rating",
  "evening_note",
  "morning_note",
  "touched",
];

function openDatabase(path) {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  applySchema(db);

  return {
    ...userQueries(db),
    ...sleepQueries(db),
    ...changeLog(db),
    ...questionQueries(db),
    ...stateQueries(db),

    // Clears logged sleep for everyone. Time zone settings are kept.
    wipeSleep: db.transaction(() => {
      db.exec("DELETE FROM sleeps; DELETE FROM changes; DELETE FROM asking; DELETE FROM buttons;");
    }),
    close: () => db.close(),
  };
}

function userQueries(db) {
  const save = db.prepare(`
    INSERT INTO users (user_id, username) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET username = excluded.username`);
  const getZone = db.prepare("SELECT zone FROM users WHERE user_id = ?");
  const setZone = db.prepare("UPDATE users SET zone = ? WHERE user_id = ?");

  return {
    saveUser: (userId, username) => save.run(userId, username),
    getZone: (userId) => getZone.get(userId)?.zone ?? null,
    setZone: (userId, zone) => setZone.run(zone, userId),
  };
}

function sleepQueries(db) {
  const one = db.prepare("SELECT * FROM sleeps WHERE id = ? AND user_id = ?");
  const open = db.prepare("SELECT * FROM sleeps WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1");
  const latest = db.prepare("SELECT * FROM sleeps WHERE user_id = ? ORDER BY touched DESC, id DESC LIMIT 1");
  const unfinished = db.prepare(`
    SELECT * FROM sleeps WHERE user_id = ? AND status IN ('open', 'incomplete') ORDER BY bed_ms DESC, id DESC`);
  const history = db.prepare("SELECT * FROM sleeps WHERE user_id = ? ORDER BY bed_ms DESC, id DESC LIMIT ?");
  const byNumber = db.prepare("SELECT * FROM sleeps WHERE user_id = ? ORDER BY bed_ms, id LIMIT 1 OFFSET ?");
  const number = db.prepare("SELECT COUNT(*) AS n FROM sleeps WHERE user_id = ? AND (bed_ms, id) <= (?, ?)");
  const count = db.prepare("SELECT COUNT(*) AS n FROM sleeps WHERE user_id = ?");
  const countIncomplete = db.prepare("SELECT COUNT(*) AS n FROM sleeps WHERE status = 'incomplete'");
  const overlap = db.prepare(`
    SELECT * FROM sleeps
    WHERE user_id = ? AND status = 'complete' AND wake_ms > ? AND bed_ms < ?
    ORDER BY wake_ms DESC LIMIT 1`);
  const completed = db.prepare(`
    SELECT sleeps.*, users.username FROM sleeps JOIN users USING (user_id)
    WHERE status = 'complete' AND wake_ms >= ? ORDER BY bed_ms, id`);

  return {
    // Only finds the user's own entries.
    getSleep: (userId, id) => one.get(id, userId) ?? null,
    getOpenSleep: (userId) => open.get(userId) ?? null,
    getLatestSleep: (userId) => latest.get(userId) ?? null,
    getUnfinishedSleeps: (userId) => unfinished.all(userId),
    getHistory: (userId, limit) => history.all(userId, limit),
    // People see entries numbered 1, 2, 3... by bedtime, with no gaps. Ids are
    // shared by everyone and never reused, so they are only used internally.
    getSleepByNumber: (userId, n) => (n >= 1 ? byNumber.get(userId, n - 1) ?? null : null),
    getNumber: (sleep) => number.get(sleep.user_id, sleep.bed_ms, sleep.id).n,
    countSleeps: (userId) => count.get(userId).n,
    countIncomplete: () => countIncomplete.get().n,
    // A completed sleep that shares any time with fromMs..toMs.
    findOverlap: (userId, fromMs, toMs) => overlap.get(userId, fromMs, toMs) ?? null,
    // Everyone's completed sleep, oldest first, with usernames.
    getCompletedSleeps: (wokeSinceMs = 0) => completed.all(wokeSinceMs),
  };
}

function changeLog(db) {
  const getSleep = db.prepare("SELECT * FROM sleeps WHERE id = ?");
  const putSleep = db.prepare(`
    INSERT OR REPLACE INTO sleeps (${SLEEP_COLUMNS.join(", ")})
    VALUES (${SLEEP_COLUMNS.map(() => "?").join(", ")})`);
  const deleteSleep = db.prepare("DELETE FROM sleeps WHERE id = ?");
  const nextTouched = db.prepare("SELECT COALESCE(MAX(touched), 0) + 1 AS n FROM sleeps");

  const addChange = db.prepare("INSERT INTO changes (user_id, label, rows_json) VALUES (?, ?, ?)");
  const deleteChange = db.prepare("DELETE FROM changes WHERE id = ?");
  const dropReverted = db.prepare("DELETE FROM changes WHERE user_id = ? AND reverted = 1");
  const setReverted = db.prepare("UPDATE changes SET reverted = ? WHERE id = ?");
  const lastChange = db.prepare(
    "SELECT * FROM changes WHERE user_id = ? AND reverted = 0 ORDER BY id DESC LIMIT 1");
  const lastReverted = db.prepare(
    "SELECT * FROM changes WHERE user_id = ? AND reverted = 1 ORDER BY id ASC LIMIT 1");

  // Adds the row if it has no id. Returns the id.
  const put = (row) => Number(putSleep.run(...SLEEP_COLUMNS.map((column) => row[column] ?? null)).lastInsertRowid);

  // Puts a row back to how it was. A null version means it didn't exist.
  const restore = (id, version) => (version ? put(version) : deleteSleep.run(id));

  function applyItem(userId, { keepOrder, deleted, ...fields }) {
    const before = fields.id == null ? null : getSleep.get(fields.id);
    if (deleted) {
      deleteSleep.run(fields.id);
      return { id: fields.id, before, after: null };
    }
    const after = {
      bed_zone_flagged: 0,
      bed_typed: 0,
      ...before,
      ...fields,
      user_id: userId,
      touched: keepOrder ? before.touched : nextTouched.get().n,
    };
    after.id = put(after);
    return { id: after.id, before, after };
  }

  return {
    // Saves one user action: all of it, or none. Each item is one of
    //   a new row, without an id
    //   { id, ...fields to change }, plus keepOrder: true to not make it the latest
    //   { id, deleted: true }
    // Returns the last item's row as saved, or null if it was deleted.
    recordChange: db.transaction((userId, label, items) => {
      const rows = items.map((item) => applyItem(userId, item));
      dropReverted.run(userId);
      addChange.run(userId, label, JSON.stringify(rows));
      const last = rows.at(-1);
      return last.after && getSleep.get(last.id);
    }),

    // Takes back the user's latest action. Returns its label, or null.
    resetLast: db.transaction((userId) => {
      const change = lastChange.get(userId);
      if (!change) return null;
      for (const { id, before } of JSON.parse(change.rows_json).reverse()) restore(id, before);
      setReverted.run(1, change.id);
      return change.label;
    }),

    // Reverses the latest reset, or else the latest action if it was a delete.
    // Returns its label, or null.
    undo: db.transaction((userId) => {
      const reset = lastReverted.get(userId);
      if (reset) {
        for (const { id, after } of JSON.parse(reset.rows_json)) restore(id, after);
        setReverted.run(0, reset.id);
        return reset.label;
      }

      const change = lastChange.get(userId);
      const rows = change ? JSON.parse(change.rows_json) : [];
      const wasDelete = rows.length > 0 && rows.every((row) => row.after === null);
      if (!wasDelete) return null;
      for (const { id, before } of rows) restore(id, before);
      deleteChange.run(change.id);
      return change.label;
    }),
  };
}

function questionQueries(db) {
  const getQuestion = db.prepare("SELECT data_json FROM asking WHERE user_id = ?");
  const setQuestion = db.prepare("INSERT OR REPLACE INTO asking (user_id, data_json) VALUES (?, ?)");
  const clearQuestion = db.prepare("DELETE FROM asking WHERE user_id = ?");
  const addButtons = db.prepare(
    "INSERT INTO buttons (key, asked_by, choices_json, expires_ms) VALUES (?, ?, ?, ?)");
  const getButtons = db.prepare("SELECT * FROM buttons WHERE key = ? AND expires_ms >= ?");
  const deleteButtons = db.prepare("DELETE FROM buttons WHERE key = ?");
  const deleteExpired = db.prepare("DELETE FROM buttons WHERE expires_ms < ?");

  return {
    // The rating question a user was asked last: { sleepId, field, older, isFull, text },
    // plus { messageId, isAlone } once it has been sent.
    getQuestion: (userId) => {
      const row = getQuestion.get(userId);
      return row ? JSON.parse(row.data_json) : null;
    },
    setQuestion: (userId, question) => setQuestion.run(userId, JSON.stringify(question)),
    clearQuestion: (userId) => clearQuestion.run(userId),

    addButtons: ({ key, askedBy, choices, expiresMs }) =>
      addButtons.run(key, askedBy, JSON.stringify(choices), expiresMs),
    getButtons: (key, nowMs) => {
      const row = getButtons.get(key, nowMs);
      return row ? { askedBy: row.asked_by, choices: JSON.parse(row.choices_json) } : null;
    },
    deleteButtons: (key) => deleteButtons.run(key),
    deleteExpiredButtons: (nowMs) => deleteExpired.run(nowMs),
  };
}

function stateQueries(db) {
  const get = db.prepare("SELECT value FROM bot_state WHERE key = ?");
  const set = db.prepare("INSERT OR REPLACE INTO bot_state (key, value) VALUES (?, ?)");
  return {
    getState: (key) => get.get(key)?.value ?? null,
    setState: (key, value) => set.run(key, value),
  };
}

module.exports = { openDatabase };

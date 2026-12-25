// src/db.js
// Storage. One row in `sleeps` is one sleep or nap, and is what the CSV shows.
//
// Every change goes through `change()`, which remembers what the row looked
// like before and after. That is all "reset last" and "undo" need.
//
// Older versions of the bot used tables named `sessions`, `checkins`, etc.
// They are not read, changed or deleted by this version.
const Database = require("better-sqlite3");

const COLUMNS = [
  "id",
  "user_id",
  "type", // sleep | nap
  "status", // open | complete | incomplete
  "bed_ms",
  "bed_zone",
  "bed_zone_flagged", // 1 if the zone was given on the message itself
  "bed_typed", // 1 if the time was typed in, 0 if it was the moment of the message
  "wake_ms",
  "wake_zone",
  "wake_typed",
  "evening_rating",
  "morning_rating",
  "evening_note",
  "morning_note",
  "touched", // goes up with every action, so the latest one can be found
];

function initDb(dbPath) {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      zone TEXT
    );

    CREATE TABLE IF NOT EXISTS sleeps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('sleep','nap')),
      status TEXT NOT NULL CHECK(status IN ('open','complete','incomplete')),
      bed_ms INTEGER NOT NULL,
      bed_zone TEXT NOT NULL,
      bed_zone_flagged INTEGER NOT NULL DEFAULT 0,
      bed_typed INTEGER NOT NULL DEFAULT 0,
      wake_ms INTEGER,
      wake_zone TEXT,
      wake_typed INTEGER,
      evening_rating INTEGER CHECK(evening_rating BETWEEN 1 AND 10),
      morning_rating INTEGER CHECK(morning_rating BETWEEN 1 AND 10),
      evening_note TEXT,
      morning_note TEXT,
      CHECK(status <> 'complete' OR (wake_ms > bed_ms AND wake_zone IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_sleeps_user ON sleeps(user_id, status);

    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      rows_json TEXT NOT NULL,
      reverted INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_changes_user ON changes(user_id, reverted);

    -- The rating question each user was asked last, so "!7" can answer it.
    CREATE TABLE IF NOT EXISTS asking (
      user_id TEXT PRIMARY KEY,
      data_json TEXT NOT NULL
    );

    -- Buttons that haven't been pressed yet. Stored so they survive a restart.
    CREATE TABLE IF NOT EXISTS buttons (
      key TEXT PRIMARY KEY,
      asked_by TEXT NOT NULL,
      choices_json TEXT NOT NULL,
      expires_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Databases made before `touched` existed.
  if (!db.prepare("PRAGMA table_info(sleeps)").all().some((c) => c.name === "touched")) {
    db.exec("ALTER TABLE sleeps ADD COLUMN touched INTEGER");
  }

  const q = {
    seeUser: db.prepare(`
      INSERT INTO users (user_id, username) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET username = excluded.username`),
    getUser: db.prepare(`SELECT * FROM users WHERE user_id = ?`),
    setZone: db.prepare(`UPDATE users SET zone = ? WHERE user_id = ?`),
    getSleep: db.prepare(`SELECT * FROM sleeps WHERE id = ?`),
    putSleep: db.prepare(`
      INSERT OR REPLACE INTO sleeps (${COLUMNS.join(", ")})
      VALUES (${COLUMNS.map(() => "?").join(", ")})`),
    deleteSleep: db.prepare(`DELETE FROM sleeps WHERE id = ?`),
    openSleep: db.prepare(`SELECT * FROM sleeps WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`),
    latestSleep: db.prepare(`SELECT * FROM sleeps WHERE user_id = ? ORDER BY COALESCE(touched, 0) DESC, id DESC LIMIT 1`),
    unfinished: db.prepare(`
      SELECT * FROM sleeps WHERE user_id = ? AND status <> 'complete' ORDER BY bed_ms DESC, id DESC`),
    history: db.prepare(`SELECT * FROM sleeps WHERE user_id = ? ORDER BY bed_ms DESC, id DESC LIMIT ?`),
    countSleeps: db.prepare(`SELECT COUNT(*) AS n FROM sleeps WHERE user_id = ?`),
    nextTouch: db.prepare(`SELECT COALESCE(MAX(touched), 0) + 1 AS n FROM sleeps`),
    forgetChange: db.prepare(`DELETE FROM changes WHERE id = ?`),
    overlap: db.prepare(`
      SELECT * FROM sleeps
      WHERE user_id = ? AND status = 'complete' AND wake_ms > ? AND bed_ms < ?
      ORDER BY wake_ms DESC LIMIT 1`),
    completed: db.prepare(`
      SELECT s.*, u.username FROM sleeps s JOIN users u ON u.user_id = s.user_id
      WHERE s.status = 'complete' ORDER BY s.bed_ms, s.id`),
    countIncomplete: db.prepare(`SELECT COUNT(*) AS n FROM sleeps WHERE status = 'incomplete'`),
    addChange: db.prepare(`INSERT INTO changes (user_id, label, rows_json) VALUES (?, ?, ?)`),
    dropReverted: db.prepare(`DELETE FROM changes WHERE user_id = ? AND reverted = 1`),
    lastChange: db.prepare(`SELECT * FROM changes WHERE user_id = ? AND reverted = 0 ORDER BY id DESC LIMIT 1`),
    lastReverted: db.prepare(`SELECT * FROM changes WHERE user_id = ? AND reverted = 1 ORDER BY id ASC LIMIT 1`),
    setReverted: db.prepare(`UPDATE changes SET reverted = ? WHERE id = ?`),
    getAsking: db.prepare(`SELECT data_json FROM asking WHERE user_id = ?`),
    setAsking: db.prepare(`INSERT OR REPLACE INTO asking (user_id, data_json) VALUES (?, ?)`),
    clearAsking: db.prepare(`DELETE FROM asking WHERE user_id = ?`),
    addQuestion: db.prepare(`INSERT INTO buttons (key, asked_by, choices_json, expires_ms) VALUES (?, ?, ?, ?)`),
    getQuestion: db.prepare(`SELECT * FROM buttons WHERE key = ?`),
    deleteQuestion: db.prepare(`DELETE FROM buttons WHERE key = ?`),
    expireQuestions: db.prepare(`DELETE FROM buttons WHERE expires_ms < ?`),
    getState: db.prepare(`SELECT value FROM bot_state WHERE key = ?`),
    setState: db.prepare(`
      INSERT INTO bot_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
  };

  const newId = db.prepare(`
    INSERT INTO sleeps (user_id, type, status, bed_ms, bed_zone) VALUES (?, 'sleep', 'open', 0, 'UTC')`);

  const put = (row) => q.putSleep.run(...COLUMNS.map((c) => row[c] ?? null));

  return {
    seeUser: (userId, username) => q.seeUser.run(userId, username),
    getZone: (userId) => q.getUser.get(userId)?.zone || null,
    setZone: (userId, zone) => q.setZone.run(zone, userId),

    openSleep: (userId) => q.openSleep.get(userId) || null,
    latestSleep: (userId) => q.latestSleep.get(userId) || null,
    unfinishedSleeps: (userId) => q.unfinished.all(userId),
    history: (userId, limit) => q.history.all(userId, limit),
    countSleeps: (userId) => Number(q.countSleeps.get(userId).n),
    // Only finds the user's own entries.
    getSleep: (userId, id) => {
      const row = q.getSleep.get(id);
      return row && row.user_id === userId ? row : null;
    },
    // A completed sleep that shares any time with fromMs..toMs.
    findOverlap: (userId, fromMs, toMs) => q.overlap.get(userId, fromMs, toMs) || null,
    completedSleeps: () => q.completed.all(),
    countIncomplete: () => Number(q.countIncomplete.get().n),

    // Save one user action. Each item is a full row to add (no id) or the
    // changed fields of an existing row (with id), or { id, deleted: true }.
    // `keepOrder: true` changes a row without making it the latest entry.
    // All of it saves, or none. The last item counts as the latest entry.
    change: db.transaction((userId, label, items) => {
      const rows = items.map(({ keepOrder, ...item }) => {
        const before = item.id == null ? null : { ...q.getSleep.get(item.id) };
        if (item.deleted) {
          q.deleteSleep.run(item.id);
          return { id: item.id, before, after: null };
        }
        const id = item.id ?? Number(newId.run(userId).lastInsertRowid);
        const after = { bed_zone_flagged: 0, bed_typed: 0, ...before, ...item, id, user_id: userId, touched: keepOrder ? before.touched : Number(q.nextTouch.get().n) };
        put(after);
        return { id, before, after };
      });
      q.dropReverted.run(userId);
      q.addChange.run(userId, label, JSON.stringify(rows));
    }),

    // Take back the user's latest action. Returns its label, or null.
    resetLast: db.transaction((userId) => {
      const change = q.lastChange.get(userId);
      if (!change) return null;
      for (const { id, before } of JSON.parse(change.rows_json).reverse()) {
        if (before) put(before);
        else q.deleteSleep.run(id);
      }
      q.setReverted.run(1, change.id);
      return change.label;
    }),

    // Reverse the latest reset, or else the latest action if it was a delete.
    // Returns its label, or null.
    undo: db.transaction((userId) => {
      const reset = q.lastReverted.get(userId);
      if (reset) {
        for (const { id, after } of JSON.parse(reset.rows_json)) {
          if (after) put(after);
          else q.deleteSleep.run(id);
        }
        q.setReverted.run(0, reset.id);
        return reset.label;
      }
      const latest = q.lastChange.get(userId);
      const rows = latest ? JSON.parse(latest.rows_json) : [];
      if (rows.length === 0 || rows.some((r) => r.after)) return null;
      for (const { before } of rows) put(before);
      q.forgetChange.run(latest.id);
      return latest.label;
    }),

    // { sleepId, field, older } or null. See askRating in checkin.js.
    getAsking: (userId) => JSON.parse(q.getAsking.get(userId)?.data_json ?? "null"),
    setAsking: (userId, data) => q.setAsking.run(userId, JSON.stringify(data)),
    clearAsking: (userId) => q.clearAsking.run(userId),

    addQuestion: (key, askedBy, choices, expiresMs) => q.addQuestion.run(key, askedBy, JSON.stringify(choices), expiresMs),
    getQuestion: (key, nowMs) => {
      q.expireQuestions.run(nowMs);
      const row = q.getQuestion.get(key);
      return row ? { askedBy: row.asked_by, choices: JSON.parse(row.choices_json) } : null;
    },
    deleteQuestion: (key) => q.deleteQuestion.run(key),

    // Clears logged sleep for everyone. Time zone settings are kept.
    wipeAll: db.transaction(() => {
      db.exec(`DELETE FROM sleeps; DELETE FROM changes; DELETE FROM asking; DELETE FROM buttons;`);
    }),

    getState: (key) => q.getState.get(key)?.value ?? null,
    setState: (key, value) => q.setState.run(key, value),

    close: () => db.close(),
  };
}

module.exports = { initDb };

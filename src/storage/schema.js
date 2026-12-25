// Database tables.
//
// The first version of the bot used tables named `sessions`, `checkins`, etc.
// This version doesn't read, change or delete them.

const TABLES = `
  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    zone TEXT -- null means the default
  );

  -- One row is one sleep or nap.
  --   open:       waiting for a gm
  --   incomplete: replaced by a newer gn, or an old night waiting for a dated gm
  CREATE TABLE IF NOT EXISTS sleeps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('sleep','nap')),
    status TEXT NOT NULL CHECK(status IN ('open','complete','incomplete')),
    bed_ms INTEGER NOT NULL,
    bed_zone TEXT NOT NULL,
    bed_zone_flagged INTEGER NOT NULL DEFAULT 0, -- 1 if the message named a zone
    bed_typed INTEGER NOT NULL DEFAULT 0, -- see SOURCE in core/time.js
    wake_ms INTEGER,
    wake_zone TEXT,
    wake_typed INTEGER, -- see SOURCE in core/time.js
    evening_rating INTEGER CHECK(evening_rating BETWEEN 1 AND 10),
    morning_rating INTEGER CHECK(morning_rating BETWEEN 1 AND 10),
    evening_note TEXT,
    morning_note TEXT,
    touched INTEGER, -- the row with the highest value is the latest gn or gm
    CHECK(status <> 'complete' OR (wake_ms > bed_ms AND wake_zone IS NOT NULL))
  );

  -- Every action, with the affected rows before and after, for reset and undo.
  CREATE TABLE IF NOT EXISTS changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    label TEXT NOT NULL,
    rows_json TEXT NOT NULL,
    reverted INTEGER NOT NULL DEFAULT 0
  );

  -- The last rating question each user was asked, so "!7" can answer it.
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
`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_sleeps_user ON sleeps(user_id, status);
  CREATE INDEX IF NOT EXISTS idx_sleeps_history ON sleeps(user_id, bed_ms);
  CREATE INDEX IF NOT EXISTS idx_sleeps_touched ON sleeps(touched);
  CREATE INDEX IF NOT EXISTS idx_sleeps_wake ON sleeps(status, wake_ms);
  CREATE INDEX IF NOT EXISTS idx_changes_user ON changes(user_id, reverted);
`;

function applySchema(db) {
  db.exec(TABLES);
  const columns = db.prepare("PRAGMA table_info(sleeps)").all().map((column) => column.name);
  if (!columns.includes("touched")) db.exec("ALTER TABLE sleeps ADD COLUMN touched INTEGER");
  db.exec(INDEXES);
}

module.exports = { applySchema };

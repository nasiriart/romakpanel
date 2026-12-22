-- Romak schema (applied automatically on first run; kept here for reference / manual setup)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  duration_days INTEGER NOT NULL DEFAULT 0,
  start_on_first INTEGER NOT NULL DEFAULT 0,
  first_used INTEGER NOT NULL DEFAULT 0,
  data_limit INTEGER NOT NULL DEFAULT 0,
  used_bytes INTEGER NOT NULL DEFAULT 0,
  max_conns INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  sub_token TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_sub_token ON users(sub_token);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

ALTER TABLE sessions ADD COLUMN steam_id TEXT;
ALTER TABLE sessions ADD COLUMN avatar_url TEXT;
ALTER TABLE sessions ADD COLUMN profile_url TEXT;
ALTER TABLE sessions ADD COLUMN supporter_since INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_steam_id
  ON sessions(steam_id)
  WHERE steam_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS steam_auth_states (
  state_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_steam_auth_states_expires
  ON steam_auth_states(expires_at);

CREATE TABLE IF NOT EXISTS donations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  invoice_id TEXT UNIQUE,
  amount_usdt INTEGER NOT NULL CHECK (amount_usdt IN (3, 5, 10)),
  asset TEXT NOT NULL CHECK (asset = 'USDT'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_donations_session
  ON donations(session_id, created_at DESC);

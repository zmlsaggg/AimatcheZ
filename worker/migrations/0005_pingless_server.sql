ALTER TABLE lobbies ADD COLUMN server_state TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE lobbies ADD COLUMN server_password TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_pingless_lobby
  ON lobbies(server_key)
  WHERE server_key LIKE 'pingless:%' AND status IN ('open', 'ready', 'in_progress');

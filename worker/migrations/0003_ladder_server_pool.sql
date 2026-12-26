ALTER TABLE sessions ADD COLUMN rating_1v1 INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE sessions ADD COLUMN wins_1v1 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN losses_1v1 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN rating_2v2 INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE sessions ADD COLUMN wins_2v2 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN losses_2v2 INTEGER NOT NULL DEFAULT 0;

ALTER TABLE lobbies ADD COLUMN server_node_id TEXT;

CREATE TABLE IF NOT EXISTS game_servers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES sessions(id),
  name TEXT NOT NULL,
  server_address TEXT NOT NULL,
  server_key TEXT NOT NULL UNIQUE,
  region TEXT NOT NULL CHECK (region IN ('EU North', 'EU West', 'EU East', 'Central Europe', 'RU', 'Other')),
  max_players INTEGER NOT NULL CHECK (max_players BETWEEN 2 AND 14),
  current_players INTEGER NOT NULL DEFAULT 0 CHECK (current_players BETWEEN 0 AND 14),
  current_map TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('online', 'offline', 'disabled')),
  node_token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_heartbeat_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_game_servers_pool ON game_servers(status, region, last_heartbeat_at);
CREATE INDEX IF NOT EXISTS idx_game_servers_owner ON game_servers(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lobbies_server_node_active ON lobbies(server_node_id, status, expires_at);

CREATE TABLE IF NOT EXISTS match_results (
  lobby_id TEXT PRIMARY KEY REFERENCES lobbies(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('1v1', '2v2')),
  winner_team TEXT CHECK (winner_team IN ('A', 'B')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'disputed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS match_result_votes (
  lobby_id TEXT NOT NULL REFERENCES lobbies(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES sessions(id),
  winner_team TEXT NOT NULL CHECK (winner_team IN ('A', 'B')),
  voted_at INTEGER NOT NULL,
  PRIMARY KEY (lobby_id, player_id)
);
CREATE INDEX IF NOT EXISTS idx_match_result_votes_lobby ON match_result_votes(lobby_id, winner_team);

DROP TRIGGER IF EXISTS guard_server_capacity;
CREATE TRIGGER guard_server_capacity
BEFORE INSERT ON lobbies
WHEN NEW.status IN ('open', 'ready', 'in_progress')
BEGIN
  SELECT CASE
    WHEN (
      MAX(
        COALESCE((
          SELECT SUM(reserved_slots)
          FROM lobbies
          WHERE server_key = NEW.server_key
            AND status IN ('open', 'ready', 'in_progress')
            AND expires_at > NEW.created_at
        ), 0),
        COALESCE((
          SELECT current_players FROM game_servers WHERE server_key = NEW.server_key
        ), 0)
      ) + NEW.reserved_slots
    ) > COALESCE((
      SELECT max_players FROM game_servers WHERE server_key = NEW.server_key
    ), 10)
    THEN RAISE(ABORT, 'SERVER_CAPACITY')
  END;
END;

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL CHECK (length(nickname) BETWEEN 3 AND 16),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lobbies (
  id TEXT PRIMARY KEY,
  format TEXT NOT NULL CHECK (format IN ('1v1', '2v2', '5v5')),
  title TEXT NOT NULL DEFAULT '',
  map TEXT NOT NULL,
  region TEXT NOT NULL,
  server_address TEXT NOT NULL,
  server_key TEXT NOT NULL,
  host_id TEXT NOT NULL REFERENCES sessions(id),
  host_name TEXT NOT NULL,
  reserved_slots INTEGER NOT NULL CHECK (reserved_slots IN (2, 4, 10)),
  player_limit INTEGER NOT NULL CHECK (player_limit IN (2, 4, 10)),
  team_size INTEGER NOT NULL CHECK (team_size IN (1, 2, 5)),
  status TEXT NOT NULL CHECK (status IN ('open', 'ready', 'in_progress', 'closed', 'expired')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lobbies_active_created
  ON lobbies(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lobbies_server_active
  ON lobbies(server_key, status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_5v5
  ON lobbies(format)
  WHERE format = '5v5' AND status IN ('open', 'ready', 'in_progress');

CREATE TABLE IF NOT EXISTS lobby_players (
  lobby_id TEXT NOT NULL REFERENCES lobbies(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES sessions(id),
  nickname TEXT NOT NULL,
  team TEXT NOT NULL CHECK (team IN ('A', 'B')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (lobby_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_lobby_players_lobby
  ON lobby_players(lobby_id, joined_at);

CREATE TRIGGER IF NOT EXISTS guard_server_capacity
BEFORE INSERT ON lobbies
WHEN NEW.status IN ('open', 'ready', 'in_progress')
BEGIN
  SELECT CASE
    WHEN (
      SELECT COALESCE(SUM(reserved_slots), 0)
      FROM lobbies
      WHERE server_key = NEW.server_key
        AND status IN ('open', 'ready', 'in_progress')
        AND expires_at > NEW.created_at
    ) + NEW.reserved_slots > 10
    THEN RAISE(ABORT, 'SERVER_CAPACITY')
  END;
END;

CREATE TRIGGER IF NOT EXISTS guard_one_active_5v5
BEFORE INSERT ON lobbies
WHEN NEW.format = '5v5' AND NEW.status IN ('open', 'ready', 'in_progress')
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM lobbies
      WHERE format = '5v5'
        AND status IN ('open', 'ready', 'in_progress')
        AND expires_at > NEW.created_at
    )
    THEN RAISE(ABORT, 'GLOBAL_5V5_LIMIT')
  END;
END;

CREATE TRIGGER IF NOT EXISTS guard_lobby_player_capacity
BEFORE INSERT ON lobby_players
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM lobbies
      WHERE id = NEW.lobby_id AND status = 'open'
    )
    THEN RAISE(ABORT, 'LOBBY_NOT_OPEN')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM lobby_players WHERE lobby_id = NEW.lobby_id
    ) >= (
      SELECT player_limit FROM lobbies WHERE id = NEW.lobby_id
    )
    THEN RAISE(ABORT, 'LOBBY_FULL')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM lobby_players
      WHERE lobby_id = NEW.lobby_id AND team = NEW.team
    ) >= (
      SELECT team_size FROM lobbies WHERE id = NEW.lobby_id
    )
    THEN RAISE(ABORT, 'TEAM_FULL')
  END;
END;

CREATE TRIGGER IF NOT EXISTS set_lobby_ready_after_join
AFTER INSERT ON lobby_players
BEGIN
  UPDATE lobbies
  SET status = CASE
    WHEN (SELECT COUNT(*) FROM lobby_players WHERE lobby_id = NEW.lobby_id) >= player_limit
      THEN 'ready'
    ELSE status
  END
  WHERE id = NEW.lobby_id;
END;

CREATE TRIGGER IF NOT EXISTS reopen_lobby_after_leave
AFTER DELETE ON lobby_players
BEGIN
  UPDATE lobbies
  SET status = 'open'
  WHERE id = OLD.lobby_id
    AND status = 'ready'
    AND (SELECT COUNT(*) FROM lobby_players WHERE lobby_id = OLD.lobby_id) < player_limit;
END;

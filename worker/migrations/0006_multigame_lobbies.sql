CREATE TABLE IF NOT EXISTS game_lobbies (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL CHECK (game_id IN ('standoff2', 'mlbb', 'brawlstars', 'cs16', 'cs2')),
  format TEXT NOT NULL CHECK (format IN ('1v1', '2v2', '3v3', '5v5')),
  title TEXT NOT NULL DEFAULT '',
  host_id TEXT NOT NULL REFERENCES sessions(id),
  host_name TEXT NOT NULL,
  player_limit INTEGER NOT NULL CHECK (player_limit IN (2, 4, 6, 10)),
  team_size INTEGER NOT NULL CHECK (team_size IN (1, 2, 3, 5)),
  status TEXT NOT NULL CHECK (status IN ('open', 'ready', 'in_progress', 'closed', 'expired')),
  room_code TEXT NOT NULL DEFAULT '',
  room_password TEXT NOT NULL DEFAULT '',
  server_address TEXT NOT NULL DEFAULT '',
  room_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_game_lobbies_active_created
  ON game_lobbies(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_game_lobbies_game_active
  ON game_lobbies(game_id, status, expires_at);

CREATE TABLE IF NOT EXISTS game_lobby_players (
  lobby_id TEXT NOT NULL REFERENCES game_lobbies(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES sessions(id),
  nickname TEXT NOT NULL,
  team TEXT NOT NULL CHECK (team IN ('A', 'B')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (lobby_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_game_lobby_players_lobby
  ON game_lobby_players(lobby_id, joined_at);

CREATE TABLE IF NOT EXISTS game_lobby_results (
  lobby_id TEXT PRIMARY KEY REFERENCES game_lobbies(id) ON DELETE CASCADE,
  winner_team TEXT CHECK (winner_team IN ('A', 'B')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'disputed', 'settling', 'confirmed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS game_lobby_result_votes (
  lobby_id TEXT NOT NULL REFERENCES game_lobbies(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES sessions(id),
  winner_team TEXT NOT NULL CHECK (winner_team IN ('A', 'B')),
  voted_at INTEGER NOT NULL,
  PRIMARY KEY (lobby_id, player_id)
);

CREATE TABLE IF NOT EXISTS game_ratings (
  player_id TEXT NOT NULL REFERENCES sessions(id),
  game_id TEXT NOT NULL,
  format TEXT NOT NULL,
  rating INTEGER NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, game_id, format)
);

CREATE TRIGGER IF NOT EXISTS guard_game_lobby_player_capacity
BEFORE INSERT ON game_lobby_players
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM game_lobbies
      WHERE id = NEW.lobby_id AND status = 'open'
    )
    THEN RAISE(ABORT, 'GAME_LOBBY_NOT_OPEN')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM game_lobby_players WHERE lobby_id = NEW.lobby_id
    ) >= (
      SELECT player_limit FROM game_lobbies WHERE id = NEW.lobby_id
    )
    THEN RAISE(ABORT, 'GAME_LOBBY_FULL')
  END;

  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM game_lobby_players
      WHERE lobby_id = NEW.lobby_id AND team = NEW.team
    ) >= (
      SELECT team_size FROM game_lobbies WHERE id = NEW.lobby_id
    )
    THEN RAISE(ABORT, 'GAME_TEAM_FULL')
  END;
END;

CREATE TRIGGER IF NOT EXISTS set_game_lobby_ready_after_join
AFTER INSERT ON game_lobby_players
BEGIN
  UPDATE game_lobbies
  SET status = CASE
    WHEN (SELECT COUNT(*) FROM game_lobby_players WHERE lobby_id = NEW.lobby_id) >= player_limit
      THEN 'ready'
    ELSE status
  END
  WHERE id = NEW.lobby_id;
END;

CREATE TRIGGER IF NOT EXISTS reopen_game_lobby_after_leave
AFTER DELETE ON game_lobby_players
BEGIN
  UPDATE game_lobbies
  SET status = 'open'
  WHERE id = OLD.lobby_id
    AND status = 'ready'
    AND (SELECT COUNT(*) FROM game_lobby_players WHERE lobby_id = OLD.lobby_id) < player_limit;
END;

CREATE UNIQUE INDEX IF NOT EXISTS idx_game_lobbies_unique_active_server
  ON game_lobbies(server_address)
  WHERE server_address != '' AND status = 'in_progress';

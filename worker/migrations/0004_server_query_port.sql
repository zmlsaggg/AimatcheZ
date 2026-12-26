ALTER TABLE game_servers
  ADD COLUMN query_port INTEGER CHECK (query_port IS NULL OR query_port BETWEEN 1 AND 65535);

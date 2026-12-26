ALTER TABLE lobbies ADD COLUMN server_state TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE lobbies ADD COLUMN server_password TEXT NOT NULL DEFAULT '';

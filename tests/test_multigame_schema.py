from pathlib import Path
import sqlite3
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "worker" / "migrations" / "0006_multigame_lobbies.sql"


class MultiGameSchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.execute("""
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                nickname TEXT NOT NULL,
                avatar_url TEXT
            )
        """)
        self.db.executemany(
            "INSERT INTO sessions (id, nickname) VALUES (?, ?)",
            [("player-a", "PlayerA"), ("player-b", "PlayerB"), ("player-c", "PlayerC")],
        )
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def create_lobby(self, lobby_id, game_id="standoff2", fmt="1v1", players=2, team_size=1):
        now = int(time.time() * 1000)
        self.db.execute(
            """
            INSERT INTO game_lobbies (
                id, game_id, format, title, host_id, host_name,
                player_limit, team_size, status, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
            """,
            (lobby_id, game_id, fmt, "CI test", "player-a", "PlayerA",
             players, team_size, now, now + 60 * 60 * 1000),
        )

    def test_roster_triggers_fill_balanced_teams(self):
        self.create_lobby("standoff-lobby")
        now = int(time.time() * 1000)
        self.db.execute(
            "INSERT INTO game_lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)",
            ("standoff-lobby", "player-a", "PlayerA", "A", now),
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "INSERT INTO game_lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)",
                ("standoff-lobby", "player-b", "PlayerB", "A", now + 1),
            )
        self.db.execute(
            "INSERT INTO game_lobby_players (lobby_id, player_id, nickname, team, joined_at) VALUES (?, ?, ?, ?, ?)",
            ("standoff-lobby", "player-b", "PlayerB", "B", now + 2),
        )
        status = self.db.execute(
            "SELECT status FROM game_lobbies WHERE id = ?", ("standoff-lobby",)
        ).fetchone()[0]
        self.assertEqual(status, "ready")

    def test_active_server_address_is_reserved_once(self):
        now = int(time.time() * 1000)
        self.create_lobby("cs16-a", game_id="cs16")
        self.create_lobby("cs16-b", game_id="cs16")
        address = "203.0.113.18:27015"
        self.db.execute(
            "UPDATE game_lobbies SET server_address = ?, status = 'in_progress' WHERE id = ?",
            (address, "cs16-a"),
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE game_lobbies SET server_address = ?, status = 'in_progress' WHERE id = ?",
                (address, "cs16-b"),
            )
        self.db.execute("UPDATE game_lobbies SET status = 'closed' WHERE id = ?", ("cs16-a",))
        self.db.execute(
            "UPDATE game_lobbies SET server_address = ?, status = 'in_progress' WHERE id = ?",
            (address, "cs16-b"),
        )
        status = self.db.execute(
            "SELECT status FROM game_lobbies WHERE id = ?", ("cs16-b",)
        ).fetchone()[0]
        self.assertEqual(status, "in_progress")

    def test_independent_rating_rows_exist_per_game_and_format(self):
        now = int(time.time() * 1000)
        self.db.executemany(
            """
            INSERT INTO game_ratings (player_id, game_id, format, rating, wins, losses, updated_at)
            VALUES (?, ?, ?, ?, 0, 0, ?)
            """,
            [
                ("player-a", "standoff2", "1v1", 1024, now),
                ("player-a", "standoff2", "2v2", 1000, now),
                ("player-a", "mlbb", "1v1", 1016, now),
            ],
        )
        rows = self.db.execute(
            "SELECT game_id, format, rating FROM game_ratings WHERE player_id = ? ORDER BY game_id, format",
            ("player-a",),
        ).fetchall()
        self.assertEqual(len(rows), 3)
        self.assertEqual({(row[0], row[1]) for row in rows}, {
            ("mlbb", "1v1"), ("standoff2", "1v1"), ("standoff2", "2v2")
        })


if __name__ == "__main__":
    unittest.main()

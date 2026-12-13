import logging
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

logger = logging.getLogger("aves-team-db")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_iso(dt: Optional[datetime] = None) -> str:
    return (dt or utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


class TeamDatabase:
    """SQLite persistence layer for AVES Team Chat, logically isolated from RAG/PDF storage."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS invitations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    code_hash TEXT NOT NULL UNIQUE,
                    label TEXT NOT NULL DEFAULT '',
                    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    used_at TEXT,
                    used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    revoked_at TEXT
                );

                CREATE TABLE IF NOT EXISTS team_knowledge (
                    id TEXT PRIMARY KEY,
                    author TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS game_highscores (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL,
                    score INTEGER NOT NULL,
                    lock_ons INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at, id);
                CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id);
                CREATE INDEX IF NOT EXISTS idx_invitations_code_hash ON invitations(code_hash);
                CREATE INDEX IF NOT EXISTS idx_invitations_expires_at ON invitations(expires_at);
                CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
                CREATE INDEX IF NOT EXISTS idx_team_knowledge_created_at ON team_knowledge(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_game_highscores_score ON game_highscores(score DESC, id DESC);
                """
            )

    # --- Users & Bootstrap ---
    def ensure_initial_admin(self, hash_password_fn: Callable[[str], str]) -> Optional[tuple[str, str]]:
        """Creates an initial admin user if no admin exists yet. Returns (username, password) if generated."""
        with self._connect() as conn:
            row = conn.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()
            if row is not None:
                return None

            username = os.getenv("AVES_ADMIN_USERNAME", "aves_admin").strip() or "aves_admin"
            env_password = os.getenv("AVES_ADMIN_PASSWORD", "").strip()
            generated = False
            if len(env_password) >= 8:
                password = env_password
            else:
                password = secrets.token_urlsafe(12)
                generated = True

            pw_hash = hash_password_fn(password)
            conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, 'admin', ?)",
                (username, pw_hash, utc_iso()),
            )
            if generated:
                logger.warning(
                    "============================================================\n"
                    "AVES Team Chat ilk yönetici hesabı oluşturuldu:\n"
                    "  Kullanıcı adı : %s\n"
                    "  Geçici şifre  : %s\n"
                    "(Kalıcı şifre için .env dosyasında AVES_ADMIN_PASSWORD tanımlayabilirsiniz.)\n"
                    "============================================================",
                    username,
                    password,
                )
                return (username, password)
            logger.info("AVES Team Chat yönetici hesabı (.env üzerinden) oluşturuldu: %s", username)
            return None

    def get_user_by_username(self, username: str) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            return dict(row) if row else None

    def get_user_by_id(self, user_id: int) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, role, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            return dict(row) if row else None

    def create_user(self, username: str, password_hash: str) -> dict[str, Any]:
        """Creates a new team user atomically (first user becomes admin, others member)."""
        now_str = utc_iso()
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT id FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            if existing is not None:
                raise ValueError("Bu kullanıcı adı zaten kayıtlı.")

            count_row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            role = "admin" if (count_row and int(count_row["cnt"]) == 0) else "member"

            cur = conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)",
                (username, password_hash, role, now_str),
            )
            return {
                "id": cur.lastrowid,
                "username": username,
                "role": role,
                "created_at": now_str,
            }

    def get_member_count(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            return int(row["cnt"]) if row else 0

    # --- Invitations & Atomic Registration ---
    def create_invitation(
        self,
        code_hash: str,
        created_by: int,
        expires_hours: int = 72,
        label: str = "",
    ) -> dict[str, Any]:
        now = utc_now()
        created_at = utc_iso(now)
        expires_at = utc_iso(now + timedelta(hours=expires_hours))
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO invitations (code_hash, label, created_by, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (code_hash, label.strip()[:80], created_by, created_at, expires_at),
            )
            invite_id = cur.lastrowid
        return {
            "id": invite_id,
            "label": label.strip()[:80],
            "created_at": created_at,
            "expires_at": expires_at,
            "used_at": None,
            "used_by_username": None,
        }

    def list_invitations(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    i.id,
                    i.label,
                    i.created_at,
                    i.expires_at,
                    i.used_at,
                    u.username AS used_by_username
                FROM invitations i
                LEFT JOIN users u ON u.id = i.used_by
                ORDER BY i.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_invitation(self, invite_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM invitations WHERE id = ? AND used_at IS NULL",
                (invite_id,),
            )
            return cur.rowcount > 0

    def register_with_invitation(
        self,
        username: str,
        password_hash: str,
        code_hash: str,
    ) -> dict[str, Any]:
        """Atomically validates and consumes an invitation code, creating a new team member."""
        now_str = utc_iso()
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        try:
            conn.execute("BEGIN IMMEDIATE;")
            inv = conn.execute(
                "SELECT id, expires_at, used_at FROM invitations WHERE code_hash = ?",
                (code_hash,),
            ).fetchone()
            if inv is None:
                raise ValueError("Geçersiz davet kodu.")
            if inv["used_at"] is not None:
                raise ValueError("Bu davet kodu daha önce kullanılmış.")
            if inv["expires_at"] <= now_str:
                raise ValueError("Bu davet kodunun süresi dolmuş.")

            existing = conn.execute(
                "SELECT id FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            if existing is not None:
                raise ValueError("Bu kullanıcı adı zaten kullanılıyor.")

            cur = conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, 'member', ?)",
                (username, password_hash, now_str),
            )
            user_id = cur.lastrowid

            conn.execute(
                "UPDATE invitations SET used_at = ?, used_by = ? WHERE id = ?",
                (now_str, user_id, inv["id"]),
            )
            conn.commit()
            return {
                "id": user_id,
                "username": username,
                "role": "member",
                "created_at": now_str,
            }
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # --- Sessions ---
    def create_session(self, token_hash: str, user_id: int, ttl_days: int = 7) -> str:
        now = utc_now()
        expires_at = utc_iso(now + timedelta(days=ttl_days))
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, utc_iso(now), expires_at),
            )
            # Clean up expired sessions opportunistically
            conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (utc_iso(now),))
        return expires_at

    def get_session_user(self, token_hash: str) -> Optional[dict[str, Any]]:
        now_str = utc_iso()
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.username, u.role, u.created_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                  AND s.revoked_at IS NULL
                  AND s.expires_at > ?
                """,
                (token_hash, now_str),
            ).fetchone()
            return dict(row) if row else None

    def revoke_session(self, token_hash: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
                (utc_iso(), token_hash),
            )

    # --- Messages ---
    def create_message(self, user_id: int, content: str) -> dict[str, Any]:
        now_str = utc_iso()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO messages (user_id, content, created_at) VALUES (?, ?, ?)",
                (user_id, content, now_str),
            )
            msg_id = cur.lastrowid
            row = conn.execute(
                """
                SELECT m.id, m.user_id, u.username, u.role, m.content, m.created_at
                FROM messages m
                JOIN users u ON u.id = m.user_id
                WHERE m.id = ?
                """,
                (msg_id,),
            ).fetchone()
            return dict(row)

    def get_messages(
        self,
        limit: int = 60,
        before_id: Optional[int] = None,
        after_id: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 100))
        with self._connect() as conn:
            if after_id is not None:
                rows = conn.execute(
                    """
                    SELECT m.id, m.user_id, u.username, u.role, m.content, m.created_at
                    FROM messages m
                    JOIN users u ON u.id = m.user_id
                    WHERE m.id > ?
                    ORDER BY m.id ASC
                    LIMIT ?
                    """,
                    (after_id, safe_limit),
                ).fetchall()
                return [dict(r) for r in rows]

            if before_id is not None:
                rows = conn.execute(
                    """
                    SELECT m.id, m.user_id, u.username, u.role, m.content, m.created_at
                    FROM messages m
                    JOIN users u ON u.id = m.user_id
                    WHERE m.id < ?
                    ORDER BY m.id DESC
                    LIMIT ?
                    """,
                    (before_id, safe_limit),
                ).fetchall()
                return [dict(r) for r in reversed(rows)]

            rows = conn.execute(
                """
                SELECT m.id, m.user_id, u.username, u.role, m.content, m.created_at
                FROM messages m
                JOIN users u ON u.id = m.user_id
                ORDER BY m.id DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
            return [dict(r) for r in reversed(rows)]

    def delete_message(self, message_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM messages WHERE id = ?", (message_id,))
            return cur.rowcount > 0

    # --- Team Knowledge Base ("AI'ya Öğret") ---
    def list_knowledge(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, author, content, created_at
                FROM team_knowledge
                ORDER BY created_at DESC, rowid DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def add_knowledge(self, item_id: str, author: str, content: str, created_at: Optional[str] = None) -> dict[str, Any]:
        ts = created_at or utc_iso()
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO team_knowledge (id, author, content, created_at) VALUES (?, ?, ?, ?)",
                (item_id, author, content, ts),
            )
        return {
            "id": item_id,
            "author": author,
            "content": content,
            "created_at": ts,
        }

    def delete_knowledge(self, item_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM team_knowledge WHERE id = ?", (item_id,))
            return cur.rowcount > 0

    # --- Flight Test Game High Scores ---
    def get_top_highscore(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT username, score, lock_ons, updated_at
                FROM game_highscores
                ORDER BY score DESC, id DESC
                LIMIT 1
                """
            ).fetchone()
            if row:
                return dict(row)
            return {"username": "", "score": 0, "lock_ons": 0, "updated_at": None}

    def submit_highscore(self, username: str, score: int, lock_ons: int = 0) -> dict[str, Any]:
        clean_user = username.strip()[:40] or "AVES Pilot"
        safe_score = max(0, int(score))
        safe_locks = max(0, int(lock_ons))
        now_str = utc_iso()

        with self._connect() as conn:
            row = conn.execute(
                "SELECT username, score, lock_ons, updated_at FROM game_highscores ORDER BY score DESC, id DESC LIMIT 1"
            ).fetchone()
            current_best = int(row["score"]) if row else 0

            if safe_score > current_best:
                conn.execute(
                    "INSERT INTO game_highscores (username, score, lock_ons, updated_at) VALUES (?, ?, ?, ?)",
                    (clean_user, safe_score, safe_locks, now_str),
                )
                return {
                    "is_new_record": True,
                    "username": clean_user,
                    "score": safe_score,
                    "lock_ons": safe_locks,
                    "updated_at": now_str,
                }

            if row:
                return {
                    "is_new_record": False,
                    "username": row["username"],
                    "score": int(row["score"]),
                    "lock_ons": int(row["lock_ons"]),
                    "updated_at": row["updated_at"],
                }
            return {
                "is_new_record": False,
                "username": "",
                "score": 0,
                "lock_ons": 0,
                "updated_at": None,
            }

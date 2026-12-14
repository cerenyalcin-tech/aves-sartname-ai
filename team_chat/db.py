import logging
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

logger = logging.getLogger("aves-team-db")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_iso(dt: Optional[datetime] = None) -> str:
    return (dt or utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_postgres_url(raw_url: str) -> str:
    """Normalizes postgres:// -> postgresql:// and ensures sslmode=require for remote hosts."""
    url = raw_url.strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    is_local = host in {"localhost", "127.0.0.1", "::1", ""}
    query_params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if not is_local and "sslmode" not in query_params:
        query_params["sslmode"] = "require"
        parsed = parsed._replace(query=urlencode(query_params))
        url = urlunparse(parsed)
    return url


class _DBSession:
    """Thin unified cursor/connection wrapper over sqlite3 and psycopg."""

    def __init__(self, conn: Any, is_postgres: bool) -> None:
        self._conn = conn
        self._is_postgres = is_postgres

    def _adapt(self, sql: str) -> str:
        if self._is_postgres:
            return sql.replace("?", "%s")
        return sql

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> Any:
        adapted = self._adapt(sql)
        if self._is_postgres:
            cur = self._conn.cursor()
            cur.execute(adapted, params)
            return cur
        return self._conn.execute(adapted, params)


class TeamDatabase:
    """
    Unified persistence layer for AVES (users, sessions, team chat, team knowledge, flight high scores).
    - Uses PostgreSQL automatically when DATABASE_URL is set (e.g., Neon PostgreSQL on Render).
    - Falls back seamlessly to local SQLite (WAL mode) when DATABASE_URL is not set.
    """

    def __init__(self, db_path: Path, database_url: Optional[str] = None) -> None:
        raw_url = (database_url if database_url is not None else os.getenv("DATABASE_URL", "")).strip()
        self.is_postgres = bool(raw_url)
        self.database_url = normalize_postgres_url(raw_url) if self.is_postgres else ""
        self.db_path = db_path
        self._psycopg: Any = None
        self._dict_row: Any = None

        if self.is_postgres:
            try:
                import psycopg
                from psycopg.rows import dict_row
            except ImportError as exc:
                raise RuntimeError(
                    "DATABASE_URL ayarlı ancak PostgreSQL sürücüsü kurulu değil. "
                    "Lütfen 'pip install psycopg[binary]' ile kurun."
                ) from exc
            self._psycopg = psycopg
            self._dict_row = dict_row
            logger.info("Veritabanı modu: PostgreSQL (DATABASE_URL)")
        else:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            logger.info("Veritabanı modu: Yerel SQLite (%s)", self.db_path)

        self._init_schema()

    def _open_pg_connection(self) -> Any:
        return self._psycopg.connect(
            self.database_url,
            row_factory=self._dict_row,
            connect_timeout=10,
            keepalives=1,
            keepalives_idle=30,
            keepalives_interval=10,
            keepalives_count=3,
        )

    @contextmanager
    def _connect(self) -> Iterator[_DBSession]:
        if self.is_postgres:
            conn = None
            last_exc: Optional[Exception] = None
            # Retry once on transient connection/SSL drops (common with serverless Postgres like Neon)
            for attempt in range(2):
                try:
                    conn = self._open_pg_connection()
                    break
                except (self._psycopg.OperationalError, self._psycopg.InterfaceError) as exc:
                    last_exc = exc
                    if attempt == 0:
                        logger.warning("PostgreSQL bağlantı hatası, yeniden deneniyor: %s", exc)
                    else:
                        raise
            if conn is None and last_exc is not None:
                raise last_exc
            try:
                yield _DBSession(conn, is_postgres=True)
                conn.commit()
            except Exception:
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
            return

        # Local SQLite fallback (zero-config)
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        try:
            yield _DBSession(conn, is_postgres=False)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _schema_statements(self) -> list[str]:
        pk_auto = "SERIAL PRIMARY KEY" if self.is_postgres else "INTEGER PRIMARY KEY AUTOINCREMENT"
        return [
            f"""
            CREATE TABLE IF NOT EXISTS users (
                id {pk_auto},
                username TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
                created_at TEXT NOT NULL
            )
            """,
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username))",
            f"""
            CREATE TABLE IF NOT EXISTS messages (
                id {pk_auto},
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """,
            f"""
            CREATE TABLE IF NOT EXISTS invitations (
                id {pk_auto},
                code_hash TEXT NOT NULL UNIQUE,
                label TEXT NOT NULL DEFAULT '',
                created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                used_at TEXT,
                used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                revoked_at TEXT
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS team_knowledge (
                id TEXT PRIMARY KEY,
                author TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """,
            f"""
            CREATE TABLE IF NOT EXISTS game_highscores (
                id {pk_auto},
                username TEXT NOT NULL,
                score INTEGER NOT NULL,
                lock_ons INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            )
            """,
            "CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at, id)",
            "CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_invitations_code_hash ON invitations(code_hash)",
            "CREATE INDEX IF NOT EXISTS idx_invitations_expires_at ON invitations(expires_at)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)",
            "CREATE INDEX IF NOT EXISTS idx_team_knowledge_created_at ON team_knowledge(created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_game_highscores_score ON game_highscores(score DESC, id DESC)",
        ]

    def _init_schema(self) -> None:
        with self._connect() as db:
            if not self.is_postgres:
                db.execute("PRAGMA journal_mode = WAL;")
            for stmt in self._schema_statements():
                db.execute(stmt)

    # --- Users & Bootstrap ---
    def ensure_initial_admin(self, hash_password_fn: Callable[[str], str]) -> Optional[tuple[str, str]]:
        """Creates an initial admin user if no admin exists yet. Returns (username, password) if generated."""
        with self._connect() as db:
            row = db.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()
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
            db.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, 'admin', ?)",
                (username, pw_hash, utc_iso()),
            )
            if generated:
                logger.warning(
                    "AVES Team Chat ilk yönetici hesabı oluşturuldu: %s / %s",
                    username,
                    password,
                )
                return (username, password)
            logger.info("AVES Team Chat yönetici hesabı (.env üzerinden) oluşturuldu: %s", username)
            return None

    def get_user_by_username(self, username: str) -> Optional[dict[str, Any]]:
        with self._connect() as db:
            row = db.execute(
                "SELECT id, username, password_hash, role, created_at FROM users WHERE LOWER(username) = LOWER(?)",
                (username,),
            ).fetchone()
            return dict(row) if row else None

    def get_user_by_id(self, user_id: int) -> Optional[dict[str, Any]]:
        with self._connect() as db:
            row = db.execute(
                "SELECT id, username, role, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            return dict(row) if row else None

    def create_user(self, username: str, password_hash: str) -> dict[str, Any]:
        """Creates a new team user atomically (first user becomes admin, others member)."""
        now_str = utc_iso()
        with self._connect() as db:
            existing = db.execute(
                "SELECT id FROM users WHERE LOWER(username) = LOWER(?)",
                (username,),
            ).fetchone()
            if existing is not None:
                raise ValueError("Bu kullanıcı adı zaten kayıtlı.")

            count_row = db.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            role = "admin" if (count_row and int(count_row["cnt"]) == 0) else "member"

            row = db.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?) RETURNING id",
                (username, password_hash, role, now_str),
            ).fetchone()
            return {
                "id": int(row["id"]),
                "username": username,
                "role": role,
                "created_at": now_str,
            }

    def get_member_count(self) -> int:
        with self._connect() as db:
            row = db.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            return int(row["cnt"]) if row else 0

    # --- Sessions ---
    def create_session(self, token_hash: str, user_id: int, ttl_days: int = 7) -> str:
        now = utc_now()
        expires_at = utc_iso(now + timedelta(days=ttl_days))
        with self._connect() as db:
            db.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, utc_iso(now), expires_at),
            )
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (utc_iso(now),))
        return expires_at

    def get_session_user(self, token_hash: str) -> Optional[dict[str, Any]]:
        now_str = utc_iso()
        with self._connect() as db:
            row = db.execute(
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
        with self._connect() as db:
            db.execute(
                "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
                (utc_iso(), token_hash),
            )

    # --- Messages ---
    def create_message(self, user_id: int, content: str) -> dict[str, Any]:
        now_str = utc_iso()
        with self._connect() as db:
            inserted = db.execute(
                "INSERT INTO messages (user_id, content, created_at) VALUES (?, ?, ?) RETURNING id",
                (user_id, content, now_str),
            ).fetchone()
            msg_id = int(inserted["id"])
            row = db.execute(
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
        with self._connect() as db:
            if after_id is not None:
                rows = db.execute(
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
                rows = db.execute(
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

            rows = db.execute(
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
        with self._connect() as db:
            cur = db.execute("DELETE FROM messages WHERE id = ?", (message_id,))
            return cur.rowcount > 0

    # --- Team Knowledge Base ("AI'ya Öğret") ---
    def list_knowledge(self) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT id, author, content, created_at
                FROM team_knowledge
                ORDER BY created_at DESC, id DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def add_knowledge(
        self,
        item_id: str,
        author: str,
        content: str,
        created_at: Optional[str] = None,
    ) -> dict[str, Any]:
        ts = created_at or utc_iso()
        with self._connect() as db:
            db.execute(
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
        with self._connect() as db:
            cur = db.execute("DELETE FROM team_knowledge WHERE id = ?", (item_id,))
            return cur.rowcount > 0

    # --- Flight Test Game High Scores ---
    def get_top_highscore(self) -> dict[str, Any]:
        with self._connect() as db:
            row = db.execute(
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

        with self._connect() as db:
            row = db.execute(
                "SELECT username, score, lock_ons, updated_at FROM game_highscores ORDER BY score DESC, id DESC LIMIT 1"
            ).fetchone()
            current_best = int(row["score"]) if row else 0

            if safe_score > current_best:
                db.execute(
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

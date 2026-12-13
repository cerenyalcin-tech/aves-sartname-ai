import hashlib
import hmac
import os
import re
import secrets
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Optional

import bcrypt
from fastapi import HTTPException, Request, Response, WebSocket

SESSION_COOKIE_NAME = "aves_session"
SESSION_TTL_DAYS = 7
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,32}$")


class RateLimiter:
    """Simple in-memory sliding-window rate limiter."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        bucket = self._hits[key]
        cutoff = now - window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= max_requests:
            raise HTTPException(
                status_code=429,
                detail="Çok fazla istek gönderdiniz. Lütfen kısa bir süre bekleyip tekrar deneyin.",
            )
        bucket.append(now)


def load_or_create_secret(data_dir: Path) -> str:
    env_secret = os.getenv("AVES_SECRET_KEY", "").strip()
    if env_secret and len(env_secret) >= 16:
        return env_secret

    secret_file = data_dir / ".secret_key"
    if secret_file.exists():
        stored = secret_file.read_text(encoding="utf-8").strip()
        if len(stored) >= 16:
            return stored

    generated = secrets.token_hex(32)
    secret_file.parent.mkdir(parents=True, exist_ok=True)
    secret_file.write_text(generated, encoding="utf-8")
    return generated


def hash_password(password: str) -> str:
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12))
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def generate_invite_code() -> str:
    # Human-readable, high-entropy invitation code (e.g. AVES-7K3M-9P2Q-4X8R)
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    groups = ["".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3)]
    return f"AVES-{'-'.join(groups)}"


def hash_invite_code(code: str, secret_key: str) -> str:
    normalized = code.strip().upper()
    return hmac.new(
        secret_key.encode("utf-8"),
        normalized.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def validate_username(username: str) -> str:
    cleaned = username.strip()
    if not USERNAME_RE.match(cleaned):
        raise ValueError(
            "Kullanıcı adı 3-32 karakter olmalı ve yalnızca harf, rakam, '.', '_' veya '-' içermelidir."
        )
    return cleaned


def validate_password(password: str) -> str:
    if len(password) < 6:
        raise ValueError("Şifre en az 6 karakter olmalıdır.")
    if len(password) > 128:
        raise ValueError("Şifre en fazla 128 karakter olabilir.")
    return password


def is_https_request(request: Request) -> bool:
    force_secure = os.getenv("AVES_COOKIE_SECURE", "").strip().lower()
    if force_secure in {"1", "true", "yes"}:
        return True
    if force_secure in {"0", "false", "no"}:
        return False
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return forwarded_proto == "https" or request.url.scheme == "https"


def set_session_cookie(response: Response, raw_token: str, request: Request) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
        max_age=SESSION_TTL_DAYS * 24 * 3600,
    )


def clear_session_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
    )


def get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"


def extract_ws_session_token(websocket: WebSocket) -> Optional[str]:
    return websocket.cookies.get(SESSION_COOKIE_NAME)


def serialize_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "role": user["role"],
    }

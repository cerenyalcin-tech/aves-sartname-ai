import logging
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from team_chat.auth import (
    SESSION_COOKIE_NAME,
    RateLimiter,
    clear_session_cookie,
    extract_ws_session_token,
    generate_session_token,
    get_client_ip,
    hash_password,
    hash_session_token,
    serialize_user,
    set_session_cookie,
    validate_password,
    validate_username,
    verify_password,
)
from team_chat.db import TeamDatabase
from team_chat.ws import ConnectionManager

logger = logging.getLogger("aves-team-router")

MAX_MESSAGE_LENGTH = 2000


class ChatAuthRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=32)
    password: str = Field(..., min_length=6, max_length=128)


class MessageRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=MAX_MESSAGE_LENGTH)


def create_team_chat_router(data_dir: Path) -> tuple[APIRouter, TeamDatabase, ConnectionManager]:
    db = TeamDatabase(data_dir / "aves_team.db")
    ws_manager = ConnectionManager()
    rate_limiter = RateLimiter()

    router = APIRouter(tags=["team-chat"])

    def get_optional_user(request: Request) -> Optional[dict[str, Any]]:
        raw_token = request.cookies.get(SESSION_COOKIE_NAME)
        if not raw_token:
            return None
        return db.get_session_user(hash_session_token(raw_token))

    def require_user(request: Request) -> dict[str, Any]:
        user = get_optional_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Bu işlem için giriş yapmanız gerekiyor.")
        return user

    def require_admin(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
        if user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Bu işlem yalnızca yöneticiler için yetkilidir.")
        return user

    @router.post("/api/chat/auth")
    async def chat_auth(payload: ChatAuthRequest, request: Request, response: Response):
        """Username + password auth: logs in existing user or auto-creates new account."""
        rate_limiter.check(f"auth:{get_client_ip(request)}", max_requests=15, window_seconds=60)
        try:
            username = validate_username(payload.username)
            password = validate_password(payload.password)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        existing = db.get_user_by_username(username)
        created = False
        if existing is not None:
            if not verify_password(password, existing["password_hash"]):
                raise HTTPException(status_code=401, detail="Şifre hatalı.")
            user = existing
        else:
            pw_hash = hash_password(password)
            try:
                user = db.create_user(username=username, password_hash=pw_hash)
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            created = True

        raw_token = generate_session_token()
        db.create_session(hash_session_token(raw_token), user["id"])
        set_session_cookie(response, raw_token, request)

        if created:
            await ws_manager.broadcast_presence(db.get_member_count())

        return {
            "user": serialize_user(user),
            "created": created,
            "member_count": db.get_member_count(),
            "online_count": ws_manager.online_count,
        }

    @router.get("/api/team/me")
    async def get_me(request: Request):
        user = get_optional_user(request)
        return {
            "authenticated": user is not None,
            "user": serialize_user(user) if user else None,
            "member_count": db.get_member_count() if user else None,
            "online_count": ws_manager.online_count if user else None,
        }

    @router.post("/api/team/logout")
    async def logout(request: Request, response: Response):
        raw_token = request.cookies.get(SESSION_COOKIE_NAME)
        if raw_token:
            db.revoke_session(hash_session_token(raw_token))
        clear_session_cookie(response, request)
        return {"ok": True}

    @router.get("/api/team/messages")
    async def list_messages(
        limit: int = Query(default=60, ge=1, le=100),
        before_id: Optional[int] = Query(default=None, ge=1),
        after_id: Optional[int] = Query(default=None, ge=0),
        _user: dict[str, Any] = Depends(require_user),
    ):
        messages = db.get_messages(limit=limit, before_id=before_id, after_id=after_id)
        return {
            "messages": messages,
            "member_count": db.get_member_count(),
            "online_count": ws_manager.online_count,
        }

    @router.post("/api/team/messages")
    async def post_message(
        payload: MessageRequest,
        user: dict[str, Any] = Depends(require_user),
    ):
        rate_limiter.check(f"msg:{user['id']}", max_requests=30, window_seconds=60)
        cleaned = payload.content.strip()
        if not cleaned:
            raise HTTPException(status_code=400, detail="Boş mesaj gönderilemez.")
        if len(cleaned) > MAX_MESSAGE_LENGTH:
            raise HTTPException(
                status_code=400,
                detail=f"Mesaj en fazla {MAX_MESSAGE_LENGTH} karakter olabilir.",
            )

        msg = db.create_message(user["id"], cleaned)
        await ws_manager.broadcast({"type": "message", "message": msg})
        return {"message": msg}

    @router.delete("/api/team/messages/{message_id}")
    async def remove_message(
        message_id: int,
        _admin: dict[str, Any] = Depends(require_admin),
    ):
        deleted = db.delete_message(message_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Mesaj bulunamadı.")
        await ws_manager.broadcast({"type": "message_deleted", "message_id": message_id})
        return {"deleted": True, "message_id": message_id}

    @router.websocket("/api/team/ws")
    async def team_websocket(websocket: WebSocket):
        raw_token = extract_ws_session_token(websocket)
        user = db.get_session_user(hash_session_token(raw_token)) if raw_token else None
        if not user:
            await websocket.close(code=4401, reason="Unauthorized")
            return

        await ws_manager.connect(websocket, user)
        try:
            await ws_manager.broadcast_presence(db.get_member_count())
            while True:
                data = await websocket.receive_json()
                msg_type = data.get("type")
                if msg_type == "ping":
                    await websocket.send_json({"type": "pong"})
                    continue

                if msg_type == "message":
                    try:
                        rate_limiter.check(f"msg:{user['id']}", max_requests=30, window_seconds=60)
                    except HTTPException as exc:
                        await websocket.send_json({"type": "error", "detail": exc.detail})
                        continue

                    cleaned = str(data.get("content", "")).strip()
                    if not cleaned:
                        continue
                    if len(cleaned) > MAX_MESSAGE_LENGTH:
                        await websocket.send_json(
                            {
                                "type": "error",
                                "detail": f"Mesaj en fazla {MAX_MESSAGE_LENGTH} karakter olabilir.",
                            }
                        )
                        continue

                    msg = db.create_message(user["id"], cleaned)
                    await ws_manager.broadcast({"type": "message", "message": msg})
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.debug("WebSocket bağlantısı kapandı (%s): %s", user["username"], exc)
        finally:
            await ws_manager.disconnect(websocket)
            await ws_manager.broadcast_presence(db.get_member_count())

    return router, db, ws_manager

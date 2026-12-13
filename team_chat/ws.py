import asyncio
import logging
from typing import Any

from fastapi import WebSocket

logger = logging.getLogger("aves-team-ws")


class ConnectionManager:
    """Manages active WebSocket connections and online user presence for the shared AVES Team room."""

    def __init__(self) -> None:
        self._connections: dict[WebSocket, dict[str, Any]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, websocket: WebSocket, user: dict[str, Any]) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections[websocket] = {
                "id": user["id"],
                "username": user["username"],
                "role": user["role"],
            }

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections.pop(websocket, None)

    @property
    def online_count(self) -> int:
        return len({u["id"] for u in self._connections.values()})

    async def broadcast(self, payload: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self._connections.keys())

        dead: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)

        if dead:
            async with self._lock:
                for ws in dead:
                    self._connections.pop(ws, None)

    async def broadcast_presence(self, member_count: int) -> None:
        await self.broadcast(
            {
                "type": "presence",
                "online_count": self.online_count,
                "member_count": member_count,
            }
        )

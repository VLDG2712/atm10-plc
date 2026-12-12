"""Browser connections (/ws/ui). Every client gets its own send queue and writer task, so one slow
phone on mobile data never holds up the others; a client that falls too far behind is dropped and
reconnects with a fresh snapshot."""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from typing import Any, Callable

from fastapi import WebSocket

from .security import role_at_least

log = logging.getLogger("atm10.hub")


@dataclass(eq=False)
class Client:
    ws: WebSocket
    user: dict
    session_id: str
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=400))
    closed: bool = False

    @property
    def role(self) -> str:
        return self.user["role"]


class Hub:
    def __init__(self) -> None:
        self.clients: set[Client] = set()

    async def run_client(self, client: Client, on_message: Callable[[Client, dict], Any]) -> None:
        """Owns the client until it disconnects: a writer task drains the queue, this loop reads."""
        self.clients.add(client)
        writer = asyncio.create_task(self._writer(client))
        try:
            while True:
                raw = await client.ws.receive_text()
                if len(raw) > 64 * 1024:
                    break
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(msg, dict):
                    await on_message(client, msg)
        except Exception:  # disconnect, bad frame
            pass
        finally:
            client.closed = True
            self.clients.discard(client)
            writer.cancel()

    async def _writer(self, client: Client) -> None:
        try:
            while True:
                text = await client.queue.get()
                await client.ws.send_text(text)
        except asyncio.CancelledError:
            pass
        except Exception:
            client.closed = True
            try:
                await client.ws.close()
            except Exception:
                pass

    def _put(self, client: Client, text: str) -> None:
        if client.closed:
            return
        try:
            client.queue.put_nowait(text)
        except asyncio.QueueFull:
            log.info("dropping slow client %s", client.user.get("username"))
            client.closed = True
            asyncio.create_task(self._close(client))

    async def _close(self, client: Client) -> None:
        try:
            await client.ws.close(code=4008)
        except Exception:
            pass

    def send(self, client: Client, msg: dict) -> None:
        self._put(client, json.dumps(msg, separators=(",", ":")))

    def broadcast(self, msg: dict, min_role: str = "viewer",
                  transform: Callable[[Client, dict], dict | None] | None = None) -> None:
        text = None
        for c in list(self.clients):
            if not role_at_least(c.role, min_role):
                continue
            if transform is not None:
                m = transform(c, msg)
                if m is not None:
                    self.send(c, m)
                continue
            if text is None:
                text = json.dumps(msg, separators=(",", ":"))
            self._put(c, text)

    def kick_session(self, session_id: str | None = None, user_id: int | None = None) -> None:
        """Logged out / password changed / user disabled: close their live connections."""
        for c in list(self.clients):
            if (session_id and c.session_id == session_id) or (user_id is not None and c.user["id"] == user_id):
                c.closed = True
                asyncio.create_task(self._close_auth(c))

    async def _close_auth(self, c: Client) -> None:
        try:
            await c.ws.close(code=4401)
        except Exception:
            pass

    def update_user(self, user: dict) -> None:
        for c in self.clients:
            if c.user["id"] == user["id"]:
                c.user = user

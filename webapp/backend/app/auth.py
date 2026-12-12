"""Users and server-side sessions. The cookie holds a random id; the database stores only its hash,
so a stolen database backup can't be used to log in, and sessions can be listed and revoked."""
from __future__ import annotations

import json
import secrets
import time
from typing import Any

from fastapi import HTTPException, Request

from .config import Settings
from .db import Database
from .security import hash_password, role_at_least, token_hash

COOKIE = "atp_session"
MAX_LIFETIME_S = 90 * 86400


def public_user(u: dict) -> dict:
    prefs = u.get("prefs")
    if isinstance(prefs, str):
        try:
            prefs = json.loads(prefs)
        except ValueError:
            prefs = {}
    return {"id": u["id"], "username": u["username"], "display": u.get("display") or "", "role": u["role"],
            "disabled": bool(u.get("disabled")), "created_at": u.get("created_at"),
            "last_login_at": u.get("last_login_at"), "prefs": prefs or {}}


class Auth:
    def __init__(self, db: Database, settings: Settings):
        self.db, self.s = db, settings

    async def bootstrap(self) -> str | None:
        """Create the first admin. Returns a generated password if none was configured."""
        row = await self.db.fetchone("SELECT COUNT(*) AS n FROM users")
        if row and row["n"] > 0:
            return None
        generated = None
        password = self.s.admin_password
        if not password:
            password = generated = secrets.token_urlsafe(12)
        await self.create_user(self.s.admin_user or "admin", password, "admin", "")
        return generated

    async def create_user(self, username: str, password: str, role: str, display: str) -> dict:
        h = await hash_password(password, self.s.scrypt_n)
        now = time.time()
        cur = await self.db.execute(
            "INSERT INTO users (username, display, pw_hash, role, created_at, pw_changed_at) VALUES (?, ?, ?, ?, ?, ?)",
            (username, display, h, role, now, now))
        return await self.db.fetchone("SELECT * FROM users WHERE id = ?", (cur.lastrowid,))

    async def admins(self) -> int:
        row = await self.db.fetchone("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0")
        return row["n"] if row else 0

    # ------------------------------------------------------------ sessions
    async def new_session(self, user_id: int, ip: str | None, ua: str | None, remember: bool) -> tuple[str, float]:
        token = secrets.token_urlsafe(32)
        now = time.time()
        idle = self.s.remember_days * 86400 if remember else self.s.session_hours * 3600
        await self.db.execute(
            "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, idle_s, ip, ua) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (token_hash(token), user_id, now, now, now + idle, idle, ip, (ua or "")[:200]))
        return token, idle

    async def lookup(self, token: str | None) -> tuple[dict, dict] | None:
        if not token or len(token) > 100:
            return None
        sid = token_hash(token)
        sess = await self.db.fetchone("SELECT * FROM sessions WHERE id = ?", (sid,))
        now = time.time()
        if not sess:
            return None
        if sess["expires_at"] < now or now - sess["created_at"] > MAX_LIFETIME_S:
            await self.db.execute("DELETE FROM sessions WHERE id = ?", (sid,))
            return None
        user = await self.db.fetchone("SELECT * FROM users WHERE id = ?", (sess["user_id"],))
        if not user or user["disabled"]:
            return None
        if now - sess["last_seen_at"] > 60:                    # sliding expiry, written at most once a minute
            await self.db.execute("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?",
                                  (now, now + sess["idle_s"], sid))
        return user, sess

    async def end_session(self, token: str | None) -> str | None:
        if not token:
            return None
        sid = token_hash(token)
        await self.db.execute("DELETE FROM sessions WHERE id = ?", (sid,))
        return sid

    async def end_user_sessions(self, user_id: int, keep: str | None = None) -> None:
        if keep:
            await self.db.execute("DELETE FROM sessions WHERE user_id = ? AND id != ?", (user_id, keep))
        else:
            await self.db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))

    async def prune(self) -> None:
        await self.db.execute("DELETE FROM sessions WHERE expires_at < ?", (time.time(),))


# ---------------------------------------------------------------- request helpers
async def current(request: Request) -> dict:
    ctx = request.app.state.ctx
    found = await ctx.auth.lookup(request.cookies.get(COOKIE))
    if not found:
        raise HTTPException(401, "Log in first.")
    user, sess = found
    request.state.user, request.state.session = user, sess
    return user


def need(role: str):
    async def dep(request: Request) -> dict:
        user = await current(request)
        if not role_at_least(user["role"], role):
            raise HTTPException(403, f"This needs the {role} role.")
        return user
    return dep


def client_ip(request: Any) -> str | None:
    c = getattr(request, "client", None)
    return c.host if c else None

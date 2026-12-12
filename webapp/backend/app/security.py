"""Passwords, tokens, login throttling and origin checks."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import secrets
import time
from urllib.parse import urlsplit

ROLES = ("viewer", "operator", "admin")
ROLE_RANK = {r: i for i, r in enumerate(ROLES)}

DEVICE_TOKEN_PREFIX = "atd_"
JOIN_KEY_PREFIX = "atj_"


def role_at_least(role: str | None, needed: str) -> bool:
    return ROLE_RANK.get(role or "", -1) >= ROLE_RANK.get(needed, 99)


# ---------------------------------------------------------------- passwords (scrypt, stdlib only)
_locks: dict[int, asyncio.Semaphore] = {}


def _hash_lock() -> asyncio.Semaphore:
    """scrypt at n=2^17 needs 128 MiB: one hash at a time (one semaphore per event loop)."""
    loop = asyncio.get_running_loop()
    lock = _locks.get(id(loop))
    if lock is None:
        lock = _locks[id(loop)] = asyncio.Semaphore(1)
    return lock


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.b64decode(s + "=" * (-len(s) % 4))


def hash_password_sync(password: str, n: int) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=n, r=8, p=1, maxmem=512 * 1024 * 1024, dklen=32)
    return f"scrypt${n}$8$1${_b64(salt)}${_b64(dk)}"


def verify_password_sync(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, dk = stored.split("$")
        if algo != "scrypt":
            return False
        calc = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=int(n), r=int(r), p=int(p),
                              maxmem=512 * 1024 * 1024, dklen=len(_unb64(dk)))
        return hmac.compare_digest(calc, _unb64(dk))
    except (ValueError, TypeError):
        return False


async def hash_password(password: str, n: int) -> str:
    async with _hash_lock():
        return await asyncio.to_thread(hash_password_sync, password, n)


async def verify_password(password: str, stored: str) -> bool:
    async with _hash_lock():
        return await asyncio.to_thread(verify_password_sync, password, stored)


# a hash to compare against when the user doesn't exist, so timing doesn't reveal usernames
_DUMMY: dict[int, str] = {}


async def dummy_verify(password: str, n: int) -> None:
    if n not in _DUMMY:
        _DUMMY[n] = await hash_password(secrets.token_hex(8), n)
    await verify_password(password, _DUMMY[n])


def password_problem(pw: str) -> str | None:
    if len(pw) < 10:
        return "Use at least 10 characters."
    if len(pw) > 256:
        return "Use at most 256 characters."
    if len(set(pw)) < 4:
        return "Use more different characters."
    return None


# ---------------------------------------------------------------- tokens
def new_token(prefix: str = "") -> str:
    return prefix + secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def token_hint(token: str) -> str:
    return token[:4] + "…" + token[-4:]


def new_id(prefix: str) -> str:
    return prefix + secrets.token_hex(4)


# ---------------------------------------------------------------- login throttling
class Throttle:
    """Failed logins per client IP and per username in a sliding window."""

    def __init__(self, per_ip: int = 10, per_user: int = 20, window_s: float = 300, user_window_s: float = 900):
        self.per_ip, self.per_user = per_ip, per_user
        self.window_s, self.user_window_s = window_s, user_window_s
        self.ip: dict[str, list[float]] = {}
        self.user: dict[str, list[float]] = {}

    def _recent(self, d: dict[str, list[float]], key: str, window: float) -> list[float]:
        now = time.time()
        lst = [t for t in d.get(key, []) if now - t < window]
        if lst:
            d[key] = lst
        else:
            d.pop(key, None)
        return lst

    def blocked(self, ip: str, username: str) -> bool:
        return (len(self._recent(self.ip, ip, self.window_s)) >= self.per_ip
                or len(self._recent(self.user, username.lower(), self.user_window_s)) >= self.per_user)

    def fail(self, ip: str, username: str) -> None:
        now = time.time()
        self.ip.setdefault(ip, []).append(now)
        self.user.setdefault(username.lower(), []).append(now)

    def success(self, ip: str, username: str) -> None:
        self.ip.pop(ip, None)
        self.user.pop(username.lower(), None)


# ---------------------------------------------------------------- origins (CSRF / cross-site websocket)
def origin_ok(origin: str | None, host: str | None, extra: list[str], public_url: str | None) -> bool:
    """Browsers always send Origin on websockets and cross-origin POSTs. It must be this site."""
    if not origin:
        return False
    o = urlsplit(origin)
    if not o.scheme or not o.netloc:
        return False
    allowed = set()
    if host:
        allowed.add(host.lower())
    if public_url:
        allowed.add(urlsplit(public_url).netloc.lower())
    for e in extra:
        allowed.add((urlsplit(e).netloc or e).lower())
    return o.netloc.lower() in allowed

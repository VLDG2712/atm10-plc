"""Alarm notifications: ntfy (phone app, self-hostable) and Web Push (browser / installed PWA)."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
from typing import Any

import httpx
from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid02
from pywebpush import WebPushException, webpush

from .config import Settings
from .db import Database
from .schema import SEV_RANK

log = logging.getLogger("atm10.notify")

DEFAULTS = {"ntfy_server": "", "ntfy_topic": "", "ntfy_token": "", "ntfy_min_sev": "warning", "push_enabled": True}
PRIORITY = {"critical": 5, "warning": 4, "info": 3}
TAGS = {"critical": ["rotating_light"], "warning": ["warning"], "info": ["information_source"]}
REPEAT_S = 300            # the same alarm notifies at most every 5 minutes (flapping)


class Notifier:
    def __init__(self, db: Database, settings: Settings):
        self.db, self.s = db, settings
        self.cfg: dict[str, Any] = dict(DEFAULTS)
        self.vapid: Vapid02 | None = None
        self.public_key = ""
        self.base_url = settings.public_url or ""
        self._recent: dict[str, float] = {}
        self._tasks: set[asyncio.Task] = set()
        self.client = httpx.AsyncClient(timeout=10)

    async def load(self) -> None:
        cfg = await self.db.get_setting("notify")
        if cfg is None:
            cfg = dict(DEFAULTS)
            if self.s.ntfy_url:                                  # NTFY_URL=https://ntfy.sh/mytopic seeds it once
                server, _, topic = self.s.ntfy_url.rstrip("/").rpartition("/")
                cfg.update(ntfy_server=server, ntfy_topic=topic, ntfy_token=self.s.ntfy_token or "")
            await self.db.set_setting("notify", cfg)
        self.cfg = {**DEFAULTS, **cfg}
        keys = await self.db.get_setting("vapid")
        if not keys:
            v = Vapid02()
            v.generate_keys()
            keys = {"private_pem": v.private_pem().decode()}
            await self.db.set_setting("vapid", keys)
        self.vapid = Vapid02.from_pem(keys["private_pem"].encode())
        raw = self.vapid.public_key.public_bytes(serialization.Encoding.X962,
                                                 serialization.PublicFormat.UncompressedPoint)
        self.public_key = base64.urlsafe_b64encode(raw).decode().rstrip("=")

    async def close(self) -> None:
        for t in list(self._tasks):
            t.cancel()
        await self.client.aclose()

    def public_cfg(self) -> dict:
        c = dict(self.cfg)
        c["ntfy_token"] = "set" if c.get("ntfy_token") else ""
        return c

    async def update(self, fields: dict) -> None:
        for k in DEFAULTS:
            if k in fields and fields[k] is not None:
                if k == "ntfy_token" and fields[k] == "set":
                    continue                                    # unchanged secret
                self.cfg[k] = fields[k]
        if self.cfg["ntfy_min_sev"] not in SEV_RANK:
            self.cfg["ntfy_min_sev"] = "warning"
        await self.db.set_setting("notify", self.cfg)

    # ------------------------------------------------------------ sending
    def _spawn(self, coro) -> None:
        t = asyncio.create_task(coro)
        self._tasks.add(t)
        t.add_done_callback(self._tasks.discard)

    async def alarm(self, a: Any, device_name: str, event: str) -> None:
        now = time.time()
        if event == "raised":
            last = self._recent.get(a.key)
            if last and now - last < REPEAT_S:
                return
            self._recent[a.key] = now
        title = f"{'Cleared: ' if event == 'cleared' else ''}{device_name}"
        payload = {"title": title, "body": a.text, "sev": a.sev, "tag": a.key, "url": "/alarms", "ts": now,
                   "event": event}
        self._spawn(self._send_all(payload, a.sev if event == "raised" else "info"))

    async def _send_all(self, payload: dict, sev: str, user_id: int | None = None) -> dict:
        results = await asyncio.gather(self._ntfy(payload, sev, force=user_id is not None),
                                       self._push(payload, sev, user_id), return_exceptions=True)
        out = {}
        for name, r in zip(("ntfy", "push"), results):
            out[name] = str(r) if isinstance(r, Exception) else r
        return out

    async def test(self, user_id: int) -> dict:
        payload = {"title": "atm10-plc", "body": "Test notification - alarms will look like this.", "sev": "info",
                   "tag": "test", "url": "/settings", "ts": time.time(), "event": "test"}
        return await self._send_all(payload, "info", user_id)

    async def _ntfy(self, p: dict, sev: str, force: bool = False) -> str:
        server, topic = (self.cfg.get("ntfy_server") or "").rstrip("/"), self.cfg.get("ntfy_topic") or ""
        if not server or not topic:
            return "not configured"
        if not force and SEV_RANK.get(sev, 0) < SEV_RANK.get(self.cfg.get("ntfy_min_sev", "warning"), 1):
            return "below minimum severity"
        body = {"topic": topic, "title": p["title"], "message": p["body"], "priority": PRIORITY.get(p["sev"], 3),
                "tags": TAGS.get(p["sev"], [])}
        if self.base_url:
            body["click"] = self.base_url + p["url"]
        headers = {}
        if self.cfg.get("ntfy_token"):
            headers["Authorization"] = f"Bearer {self.cfg['ntfy_token']}"
        r = await self.client.post(server, json=body, headers=headers)
        if r.status_code >= 300:
            raise RuntimeError(f"ntfy answered {r.status_code}: {r.text[:120]}")
        return "sent"

    async def _push(self, p: dict, sev: str, user_id: int | None = None) -> str:
        if not self.cfg.get("push_enabled") or self.vapid is None:
            return "disabled"
        q, args = "SELECT * FROM push_subs", ()
        if user_id is not None:
            q, args = "SELECT * FROM push_subs WHERE user_id = ?", (user_id,)
        subs = await self.db.fetchall(q, args)
        sent = 0
        for s in subs:
            if user_id is None and SEV_RANK.get(sev, 0) < SEV_RANK.get(s["min_sev"], 1):
                continue
            info = {"endpoint": s["endpoint"], "keys": {"p256dh": s["p256dh"], "auth": s["auth"]}}
            try:
                await asyncio.to_thread(
                    webpush, subscription_info=info, data=json.dumps(p), vapid_private_key=self.vapid,
                    vapid_claims={"sub": self.s.vapid_subject}, ttl=3600, timeout=10,
                    headers={"Urgency": "high" if p["sev"] == "critical" else "normal"})
                sent += 1
            except WebPushException as e:
                code = getattr(e.response, "status_code", None)
                if code in (404, 410):                          # subscription expired or revoked
                    await self.db.execute("DELETE FROM push_subs WHERE id = ?", (s["id"],))
                else:
                    log.warning("web push failed: %s", e)
            except Exception as e:  # network
                log.warning("web push failed: %s", e)
        return f"sent to {sent} browser(s)"

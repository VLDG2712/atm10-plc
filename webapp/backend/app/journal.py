"""Audit trail (who did what from the web) and device event logs (PLC log lines with real timestamps)."""
from __future__ import annotations

import json
import time
from typing import Any

from .db import Database
from .hub import Hub
from .util import as_list, strip_clock


class Journal:
    def __init__(self, db: Database, hub: Hub):
        self.db, self.hub = db, hub
        self.heads: dict[str, str] = {}          # device id -> newest raw log line stored

    # ------------------------------------------------------------ audit
    async def audit(self, kind: str, action: str, *, user: dict | None = None, ip: str | None = None,
                    device: Any = None, detail: Any = None, ok: bool | None = None, result: str | None = None) -> int:
        entry = {
            "ts": time.time(), "kind": kind, "action": action[:200],
            "user_id": user["id"] if user else None, "username": user["username"] if user else None,
            "ip": ip, "device_id": getattr(device, "id", None), "device_name": getattr(device, "name", None),
            "detail": json.dumps(detail)[:2000] if detail is not None else None,
            "ok": None if ok is None else int(ok), "result": (result or "")[:300] or None,
        }
        cols = list(entry)
        cur = await self.db.execute(
            f"INSERT INTO audit ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
            [entry[c] for c in cols])
        entry["id"] = cur.lastrowid
        self._publish(entry)
        return entry["id"]

    async def finish(self, audit_id: int, ok: bool, result: str) -> None:
        await self.db.execute("UPDATE audit SET ok = ?, result = ? WHERE id = ?", (int(ok), result[:300], audit_id))
        row = await self.db.fetchone("SELECT * FROM audit WHERE id = ?", (audit_id,))
        if row:
            self._publish(row)

    def _publish(self, entry: dict) -> None:
        def view(client, msg):
            e = dict(msg["entry"])
            if client.role != "admin":
                self._redact(e)
            return {"type": "audit", "entry": e}
        self.hub.broadcast({"type": "audit", "entry": entry}, transform=view)

    async def list_audit(self, *, before: float | None, limit: int, kind: str | None, device: str | None,
                         is_admin: bool) -> list[dict]:
        q, p = "SELECT * FROM audit WHERE 1=1", []
        if before:
            q += " AND ts < ?"
            p.append(before)
        if kind:
            q += " AND kind = ?"
            p.append(kind)
        if device:
            q += " AND device_id = ?"
            p.append(device)
        q += " ORDER BY ts DESC LIMIT ?"
        p.append(limit)
        rows = await self.db.fetchall(q, p)
        if not is_admin:
            for r in rows:
                self._redact(r)
        return rows

    @staticmethod
    def _redact(e: dict) -> dict:
        """Only admins see addresses, and what was typed into a failed login (sometimes a password)."""
        e["ip"] = None
        if e.get("kind") == "login":
            e["detail"] = None
        return e

    # ------------------------------------------------------------ device logs
    async def load_heads(self) -> None:
        rows = await self.db.fetchall(
            "SELECT device_id, text FROM device_events WHERE id IN (SELECT MAX(id) FROM device_events GROUP BY device_id)")
        self.heads = {r["device_id"]: r["text"] for r in rows}

    async def ingest_log(self, device_id: str, lines: Any) -> list[dict]:
        """PLC logs come newest first (max 30). Store the lines we haven't seen yet, oldest first.
        Raw lines are kept (their os.clock prefix makes them unique); the clock is stripped for display."""
        lines = [str(x)[:300] for x in as_list(lines) if isinstance(x, str)]
        if not lines:
            return []
        head = self.heads.get(device_id)
        new: list[str] = []
        for ln in lines:
            if ln == head:
                break
            new.append(ln)
        if not new:
            return []
        self.heads[device_id] = new[0]
        t = time.time()
        rows = [(device_id, t - 0.001 * (len(new) - 1 - i), ln) for i, ln in enumerate(reversed(new))]
        await self.db.executemany("INSERT INTO device_events (device_id, ts, text) VALUES (?, ?, ?)", rows)
        events = [{"ts": r[1], "text": strip_clock(r[2])} for r in rows]
        self.hub.broadcast({"type": "events", "id": device_id, "events": events})
        return events

    async def list_events(self, device_id: str | None, before: float | None, limit: int) -> list[dict]:
        q, p = "SELECT device_id, ts, text FROM device_events WHERE 1=1", []
        if device_id:
            q += " AND device_id = ?"
            p.append(device_id)
        if before:
            q += " AND ts < ?"
            p.append(before)
        q += " ORDER BY ts DESC, id DESC LIMIT ?"
        p.append(limit)
        rows = await self.db.fetchall(q, p)
        for r in rows:
            r["text"] = strip_clock(r["text"])
        return rows

    async def forget_device(self, device_id: str) -> None:
        self.heads.pop(device_id, None)
        await self.db.execute("DELETE FROM device_events WHERE device_id = ?", (device_id,))

    async def prune(self, keep_events_s: float, keep_audit_s: float) -> None:
        t = time.time()
        await self.db.execute("DELETE FROM device_events WHERE ts < ?", (t - keep_events_s,))
        await self.db.execute("DELETE FROM audit WHERE ts < ?", (t - keep_audit_s,))

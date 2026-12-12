"""Device registry and live connections: adoption, tokens, commands, state fan-out.

Three ways in (see PROTOCOL.md):
  device token (atd_)  -> an adopted device, online at once
  join key (atj_)      -> a pending entry an admin approves (or rejects) in the browser
  PLC_TOKEN (legacy)   -> "Legacy PLC", for computers still configured for the classic web-hmi
"""
from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import logging
import re
import time
from collections import deque
from dataclasses import dataclass, field, fields
from typing import Any

from fastapi import WebSocket

from .alarms import AlarmEngine
from .config import Settings
from .db import Database
from .history import Recorder
from .hub import Hub
from .journal import Journal
from .schema import CommandError, legacy_chem_schema, legacy_metrics, normalize_schema, validate_command
from .security import DEVICE_TOKEN_PREFIX, JOIN_KEY_PREFIX, new_id, new_token, token_hash, token_hint
from .updates import UpdateChecker
from .util import as_list, get_path

log = logging.getLogger("atm10.devices")

MAX_MSG = 256 * 1024
MAX_RATE = 20                       # messages per second, averaged over 5 s
HELLO_TIMEOUT = 10
CMD_TIMEOUT = 10
_IID = re.compile(r"^[0-9a-f]{16,64}$")
ROLE_NAMES = {"chem-plc": "Chemical plant", "fusion-plc": "Fusion reactor", "celestial": "Celestial station",
              "item-farm": "Item farm"}


class Gone(Exception):
    """The websocket is closed."""


@dataclass(eq=False)
class Device:
    id: str
    name: str
    role: str = "custom"
    status: str = "adopted"
    token_hash: str | None = None
    token_hint: str | None = None
    iid: str | None = None
    replaces: str | None = None
    cid: int | None = None
    label: str | None = None
    proto: int | None = None
    fw: dict = field(default_factory=dict)
    caps: list = field(default_factory=list)
    schema: dict | None = None
    color: str | None = None
    icon: str | None = None
    notes: str = ""
    sort: int = 0
    legacy: bool = False
    offline_alarm: bool = True
    created_at: float = 0.0
    adopted_at: float | None = None
    last_seen: float | None = None
    last_ip: str | None = None


DB_FIELDS = [f.name for f in fields(Device)]
JSON_FIELDS = {"fw", "caps", "schema"}


@dataclass(eq=False)
class Live:
    """What we know about a device while the server runs (only the last state is stored, every minute)."""
    conn: "Conn | None" = None
    online: bool = False
    state: dict | None = None
    state_at: float = 0.0
    connected_at: float | None = None
    remote: bool | None = None
    identify: bool = False
    msgs: int = 0
    update: dict | None = None
    saved_seen: float = 0.0
    saved_state: float = 0.0


class Conn:
    def __init__(self, ws: WebSocket, ip: str):
        self.ws, self.ip = ws, ip
        self.lock = asyncio.Lock()
        self.closed = False
        self.device: Device | None = None
        self.mode = "new"                                   # new | pending | device
        self.pending: dict[int, asyncio.Future] = {}
        self.times: deque[float] = deque(maxlen=MAX_RATE * 5)
        self.bad = 0

    async def send(self, msg: dict) -> bool:
        if self.closed:
            return False
        try:
            async with self.lock:
                await self.ws.send_text(json.dumps(msg, separators=(",", ":")))
            return True
        except Exception:
            self.closed = True
            return False

    async def close(self, code: int, reason: str = "") -> None:
        if self.closed:
            return
        self.closed = True
        try:
            await self.ws.close(code=code, reason=reason[:120])
        except Exception:
            pass

    async def recv(self) -> dict | None:
        """Next JSON object; None for a message we can't use; raises Gone when the socket closes."""
        msg = await self.ws.receive()
        if msg["type"] == "websocket.disconnect":
            self.closed = True
            raise Gone()
        raw = msg.get("text")
        if raw is None and msg.get("bytes") is not None:
            raw = msg["bytes"].decode("utf-8", "replace")
        if raw is None:
            return None
        if len(raw) > MAX_MSG:
            await self.close(4413, "message too large")
            raise Gone()
        now = time.time()
        self.times.append(now)
        if len(self.times) == self.times.maxlen and now - self.times[0] < 5:
            await self.close(4429, "too many messages")
            raise Gone()
        try:
            data = json.loads(raw)
        except ValueError:
            return None
        return data if isinstance(data, dict) else None


class DeviceManager:
    def __init__(self, db: Database, settings: Settings, hub: Hub, journal: Journal, history: Recorder,
                 alarms: AlarmEngine, updates: UpdateChecker):
        self.db, self.s, self.hub, self.journal = db, settings, hub, journal
        self.history, self.alarms, self.updates = history, alarms, updates
        self.devices: dict[str, Device] = {}
        self.live: dict[str, Live] = {}
        self.by_token: dict[str, str] = {}
        self.join_key = ""
        self.adoption: dict[str, Any] = {"mode": "open", "until": None}
        self._cmd_id = int(time.time()) % 100000 * 10
        alarms.device_name = lambda did: self.devices[did].name if did in self.devices else (did or "server")

    # ------------------------------------------------------------ registry
    async def load(self) -> None:
        for r in await self.db.fetchall("SELECT * FROM devices"):
            for k in JSON_FIELDS:
                r[k] = json.loads(r[k]) if r.get(k) else ({} if k == "fw" else [] if k == "caps" else None)
            r["legacy"], r["offline_alarm"] = bool(r["legacy"]), bool(r["offline_alarm"])
            d = Device(**{k: r[k] for k in DB_FIELDS})
            self.devices[d.id] = d
            self.live[d.id] = Live()
            if d.token_hash and d.status == "adopted":
                self.by_token[d.token_hash] = d.id
        for r in await self.db.fetchall("SELECT device_id, ts, state FROM last_state"):
            if r["device_id"] in self.live:
                lv = self.live[r["device_id"]]
                with contextlib.suppress(ValueError):
                    lv.state, lv.state_at = json.loads(r["state"]), r["ts"]
                    lv.saved_state = r["ts"]
        self.join_key = await self.db.get_setting("join_key") or ""
        if not self.join_key:
            await self.rotate_join_key()
        self.adoption = await self.db.get_setting("adoption") or {"mode": "open", "until": None}

    async def _insert(self, d: Device) -> None:
        row = {k: getattr(d, k) for k in DB_FIELDS}
        for k in JSON_FIELDS:
            row[k] = json.dumps(row[k]) if row[k] is not None else None
        row["legacy"], row["offline_alarm"] = int(d.legacy), int(d.offline_alarm)
        cols = list(row)
        await self.db.execute(f"INSERT INTO devices ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                              [row[c] for c in cols])

    async def _save(self, d: Device, *names: str) -> None:
        vals = []
        for n in names:
            v = getattr(d, n)
            if n in JSON_FIELDS:
                v = json.dumps(v) if v is not None else None
            elif isinstance(v, bool):
                v = int(v)
            vals.append(v)
        await self.db.execute(f"UPDATE devices SET {', '.join(f'{n} = ?' for n in names)} WHERE id = ?",
                              [*vals, d.id])

    def get(self, device_id: str) -> Device | None:
        return self.devices.get(device_id)

    def lv(self, d: Device) -> Live:
        return self.live.setdefault(d.id, Live())

    # ------------------------------------------------------------ adoption settings
    async def rotate_join_key(self) -> str:
        self.join_key = new_token(JOIN_KEY_PREFIX)
        await self.db.set_setting("join_key", self.join_key)
        return self.join_key

    async def set_adoption(self, mode: str, minutes: float | None = None) -> dict:
        until = time.time() + (minutes or 15) * 60 if mode == "timed" else None
        self.adoption = {"mode": mode if mode in ("open", "closed", "timed") else "open", "until": until}
        await self.db.set_setting("adoption", self.adoption)
        self.hub.broadcast({"type": "adoption", "adoption": self.adoption_view()}, min_role="admin")
        return self.adoption

    def adoption_open(self) -> bool:
        m = self.adoption.get("mode")
        if m == "timed":
            return (self.adoption.get("until") or 0) > time.time()
        return m != "closed"

    def adoption_view(self) -> dict:
        return {**self.adoption, "open": self.adoption_open(), "join_key": self.join_key}

    # ------------------------------------------------------------ views
    def summary(self, d: Device, *, state: bool = True, admin: bool = True) -> dict:
        lv = self.lv(d)
        out = {k: getattr(d, k) for k in DB_FIELDS if k not in ("token_hash", "schema")}
        out["iid"] = d.iid[:8] if d.iid else None
        if not admin:
            out["last_ip"] = None
        out.update(online=lv.online, connected=lv.conn is not None and not lv.conn.closed, connected_at=lv.connected_at,
                   remote=lv.remote, identify=lv.identify, update=lv.update, state_at=lv.state_at or None,
                   schema=d.schema)
        if state:
            out["state"] = lv.state
        return out

    def listing(self, admin: bool) -> list[dict]:
        devs = sorted(self.devices.values(), key=lambda d: (d.status != "adopted", d.sort, d.created_at))
        return [self.summary(d, admin=admin) for d in devs if admin or d.status == "adopted"]

    def publish(self, d: Device) -> None:
        def view(client, msg):
            if d.status != "adopted" and client.role != "admin":
                return None
            return {"type": "device", "device": self.summary(d, state=False, admin=client.role == "admin")}
        self.hub.broadcast({"type": "device"}, transform=view)

    # ------------------------------------------------------------ websocket from a computer
    def _classify(self, token: str | None) -> tuple[str | None, Device | None]:
        if not token:
            return None, None
        if token.startswith(DEVICE_TOKEN_PREFIX):
            did = self.by_token.get(token_hash(token))
            d = self.devices.get(did) if did else None
            if d and d.status == "adopted":
                return "device", d
            return None, None
        if self.join_key and hmac.compare_digest(token.encode(), self.join_key.encode()):
            return "join", None
        if self.s.legacy_token and hmac.compare_digest(token.encode(), self.s.legacy_token.encode()):
            return "legacy", None
        return None, None

    async def serve(self, ws: WebSocket, ip: str) -> None:
        auth = ws.headers.get("authorization", "")
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else ws.query_params.get("token")
        await ws.accept()
        conn = Conn(ws, ip)
        kind, dev = self._classify(token)
        if kind is None:
            await asyncio.sleep(0.5)
            await conn.close(4401, "credential not accepted")
            return
        if kind == "join" and not self.adoption_open():
            await conn.close(4401, "adoption is closed in the webapp")
            return
        try:
            first = await asyncio.wait_for(conn.recv(), HELLO_TIMEOUT)
        except asyncio.TimeoutError:
            await conn.close(4408, "no hello")
            return
        except Gone:
            return
        if first is None:
            await conn.close(4400, "bad first message")
            return
        hello = first if first.get("type") == "hello" else None
        try:
            if kind == "join":
                if not hello or not _IID.match(str(hello.get("iid", ""))):
                    await conn.close(4400, "joining needs a hello with iid")
                    return
                dev = await self._pending_from_hello(hello, ip)
                if dev.status == "rejected":
                    await conn.send({"type": "rejected", "msg": "rejected by an admin"})
                    await conn.close(4403, "rejected")
                    return
                await self._attach_pending(dev, conn)
            else:
                if kind == "legacy":
                    dev = await self._legacy_device()
                elif not hello:
                    await conn.close(4400, "hello expected")
                    return
                assert dev is not None
                if hello:
                    await self._apply_hello(dev, hello)
                else:
                    if dev.proto != 1:
                        dev.proto = 1
                        await self._save(dev, "proto")
                await self._attach(dev, conn)
                if hello:
                    await conn.send({"type": "welcome", "id": dev.id, "name": dev.name, "time": time.time()})
                else:
                    await self._on_message(dev, conn, first)
            await self._loop(conn)
        except Gone:
            pass
        finally:
            await self._detach(conn)

    async def _loop(self, conn: Conn) -> None:
        while True:
            msg = await conn.recv()
            if msg is None:
                conn.bad += 1
                if conn.bad > 20:
                    await conn.close(4400, "too many bad messages")
                    raise Gone()
                continue
            if conn.mode == "device" and conn.device is not None:
                await self._on_message(conn.device, conn, msg)
            elif conn.mode == "pending" and conn.device is not None and msg.get("type") == "hello":
                await self._pending_from_hello(msg, conn.ip)

    async def _on_message(self, d: Device, conn: Conn, msg: dict) -> None:
        t = msg.get("type")
        if t == "state":
            await self._on_state(d, msg)
        elif t == "ack":
            fut = conn.pending.pop(msg.get("id"), None) if isinstance(msg.get("id"), int) else None
            if fut and not fut.done():
                fut.set_result(msg)
        elif t == "schema":
            d.schema = normalize_schema(msg.get("schema"))
            await self._save(d, "schema")
            self.publish(d)
        elif t == "hello":
            await self._apply_hello(d, msg)
            await conn.send({"type": "welcome", "id": d.id, "name": d.name, "time": time.time()})

    async def _on_state(self, d: Device, msg: dict) -> None:
        now = time.time()
        lv = self.lv(d)
        state = {k: v for k, v in msg.items() if k != "type"}
        lines = state.pop("log", None)
        if d.proto == 1 or not isinstance(state.get("metrics"), dict):
            metrics = legacy_metrics(state) if d.role == "chem-plc" else {}
            if d.proto == 1:
                state["metrics"] = metrics
                if d.schema is None or not d.schema.get("metrics"):
                    d.schema = legacy_chem_schema(state)
                    await self._save(d, "schema")
                    self.publish(d)
        else:
            metrics = state["metrics"]
        was_online = lv.online
        flags = (lv.remote, lv.identify)
        lv.state, lv.state_at, lv.online, lv.msgs = state, now, True, lv.msgs + 1
        remote = state.get("remote", get_path(state, "plc.remote"))
        lv.remote = None if remote is None else bool(remote)
        lv.identify = bool(state.get("identify"))
        d.last_seen = now
        if now - lv.saved_seen > 30:
            lv.saved_seen = now
            await self._save(d, "last_seen")
        if not was_online or (lv.remote, lv.identify) != flags:     # W key, identify banner
            self.publish(d)
        await self.history.ingest(d.id, metrics, now)
        if lines is not None:
            await self.journal.ingest_log(d.id, lines)
        await self.alarms.evaluate(d, state, metrics)
        self.hub.broadcast({"type": "state", "id": d.id, "state": state, "t": now})

    async def _apply_hello(self, d: Device, h: dict) -> None:
        d.role = str(h.get("role") or d.role or "custom")[:40]
        d.label = str(h["label"])[:40] if isinstance(h.get("label"), str) else d.label
        d.cid = h["cid"] if isinstance(h.get("cid"), int) else d.cid
        if isinstance(h.get("iid"), str) and _IID.match(h["iid"]):
            d.iid = h["iid"]
        d.proto = 2
        d.fw = h["fw"] if isinstance(h.get("fw"), dict) else {}
        d.caps = [c for c in as_list(h.get("caps")) if isinstance(c, str)][:16]
        d.schema = normalize_schema(h.get("schema"))
        await self._save(d, "role", "label", "cid", "iid", "proto", "fw", "caps", "schema")
        last = d.fw.get("last_update") if isinstance(d.fw.get("last_update"), dict) else None
        if last:
            ok = bool(last.get("ok"))
            await self.journal.audit("device", "software update finished" if ok else "software update FAILED",
                                     device=d, ok=ok, result=f"ref {last.get('ref')}" + (
                                         f": {last.get('err')}" if last.get("err") else ""))
        if self.updates.latest:
            self.lv(d).update = await self.updates.info(d.fw)

    async def _attach(self, d: Device, conn: Conn) -> None:
        lv = self.lv(d)
        old = lv.conn
        if old is not None and old is not conn and not old.closed:
            await old.close(4409, "replaced by a newer connection")
        conn.device, conn.mode = d, "device"
        lv.conn, lv.connected_at = conn, time.time()
        d.last_ip = conn.ip
        await self._save(d, "last_ip")
        self.publish(d)

    async def _attach_pending(self, d: Device, conn: Conn) -> None:
        lv = self.lv(d)
        if lv.conn is not None and lv.conn is not conn:
            await lv.conn.close(4409, "replaced by a newer connection")
        conn.device, conn.mode = d, "pending"
        lv.conn, lv.connected_at = conn, time.time()
        await conn.send({"type": "pending", "msg": "waiting for approval in the webapp"})
        self.publish(d)

    async def _detach(self, conn: Conn) -> None:
        d = conn.device
        for fut in conn.pending.values():
            if not fut.done():
                fut.set_result({"ok": False, "msg": "the device disconnected"})
        if d is None:
            return
        lv = self.lv(d)
        if lv.conn is conn:
            lv.conn, lv.connected_at = None, None
            if lv.online:
                lv.online = False
            if d.id in self.devices:
                self.publish(d)

    async def _pending_from_hello(self, h: dict, ip: str) -> Device:
        now = time.time()
        iid = str(h["iid"])
        same = [d for d in self.devices.values() if d.iid == iid]
        adopted = next((d for d in same if d.status == "adopted"), None)
        d = next((d for d in same if d.status in ("pending", "rejected")), None)
        role = str(h.get("role") or "custom")[:40]
        if d is None:
            d = Device(id=new_id("dev_"), name=str(h.get("name") or ROLE_NAMES.get(role) or role)[:60],
                       role=role, status="pending", iid=iid, replaces=adopted.id if adopted else None,
                       created_at=now)
            self.devices[d.id] = d
            self.live[d.id] = Live()
            await self._insert(d)
            await self.journal.audit("device", "computer asked to join", device=d, ip=ip,
                                     detail={"role": role, "cid": h.get("cid"), "label": h.get("label")})
        d.role = role
        d.label = str(h["label"])[:40] if isinstance(h.get("label"), str) else None
        d.cid = h["cid"] if isinstance(h.get("cid"), int) else None
        d.fw = h["fw"] if isinstance(h.get("fw"), dict) else {}
        d.caps = [c for c in as_list(h.get("caps")) if isinstance(c, str)][:16]
        d.schema = normalize_schema(h.get("schema"))
        d.proto, d.last_seen, d.last_ip = 2, now, ip
        await self._save(d, "role", "label", "cid", "fw", "caps", "schema", "proto", "last_seen", "last_ip")
        return d

    async def _legacy_device(self) -> Device:
        d = next((d for d in self.devices.values() if d.legacy), None)
        if d is None:
            d = Device(id="dev_legacy", name="Legacy PLC", role="chem-plc", status="adopted", legacy=True,
                       created_at=time.time(), adopted_at=time.time(), token_hint="PLC_TOKEN")
            self.devices[d.id] = d
            self.live[d.id] = Live()
            await self._insert(d)
            await self.journal.audit("device", "legacy PLC connected (PLC_TOKEN)", device=d)
        return d

    # ------------------------------------------------------------ admin actions
    async def adopt(self, pending_id: str, *, name: str | None, user: dict, ip: str | None) -> Device:
        p = self.devices.get(pending_id)
        if not p or p.status != "pending":
            raise KeyError("no such pending device")
        token = new_token(DEVICE_TOKEN_PREFIX)
        now = time.time()
        conn = self.lv(p).conn                              # the pending computer, if it is still connected
        target = self.devices.get(p.replaces) if p.replaces else None
        if target is not None and target.status == "adopted":
            # a known computer lost its token: give the existing device a new one (history stays)
            if target.token_hash:
                self.by_token.pop(target.token_hash, None)
            target.token_hash, target.token_hint = token_hash(token), token_hint(token)
            for k in ("role", "label", "cid", "fw", "caps", "schema", "proto", "iid"):
                setattr(target, k, getattr(p, k))
            await self._save(target, "token_hash", "token_hint", "role", "label", "cid", "fw", "caps", "schema",
                             "proto", "iid")
            await self._forget(p)
        else:
            target = p
            p.status, p.adopted_at, p.replaces = "adopted", now, None
            if name:
                p.name = name.strip()[:60]
            p.token_hash, p.token_hint = token_hash(token), token_hint(token)
            await self._save(p, "status", "adopted_at", "replaces", "name", "token_hash", "token_hint")
        self.by_token[target.token_hash] = target.id
        if conn is not None and not conn.closed:
            await conn.send({"type": "adopted", "id": target.id, "name": target.name, "token": token})
            await self._attach(target, conn)
        await self.journal.audit("device", "adopted", user=user, ip=ip, device=target)
        self.publish(target)
        return target

    async def reject(self, pending_id: str, *, user: dict, ip: str | None) -> None:
        p = self.devices.get(pending_id)
        if not p or p.status != "pending":
            raise KeyError("no such pending device")
        p.status = "rejected"
        await self._save(p, "status")
        conn = self.lv(p).conn
        if conn is not None:
            await conn.send({"type": "rejected", "msg": "rejected by an admin"})
            await conn.close(4403, "rejected")
        await self.journal.audit("device", "rejected", user=user, ip=ip, device=p)
        self.publish(p)

    async def create(self, *, name: str, role: str, notes: str, user: dict, ip: str | None) -> tuple[Device, str]:
        token = new_token(DEVICE_TOKEN_PREFIX)
        now = time.time()
        d = Device(id=new_id("dev_"), name=name.strip()[:60] or "New device", role=(role or "custom")[:40],
                   status="adopted", token_hash=token_hash(token), token_hint=token_hint(token), notes=notes[:500],
                   created_at=now, adopted_at=now)
        self.devices[d.id] = d
        self.live[d.id] = Live()
        self.by_token[d.token_hash] = d.id
        await self._insert(d)
        await self.journal.audit("device", "added manually", user=user, ip=ip, device=d)
        self.publish(d)
        return d, token

    async def rotate_token(self, device_id: str, *, user: dict, ip: str | None) -> tuple[str, bool]:
        d = self.devices.get(device_id)
        if not d or d.status != "adopted" or d.legacy:
            raise KeyError("no such device")
        if d.token_hash:
            self.by_token.pop(d.token_hash, None)
        token = new_token(DEVICE_TOKEN_PREFIX)
        d.token_hash, d.token_hint = token_hash(token), token_hint(token)
        self.by_token[d.token_hash] = d.id
        await self._save(d, "token_hash", "token_hint")
        conn = self.lv(d).conn
        delivered = False
        if conn is not None and not conn.closed and d.proto == 2:
            delivered = await conn.send({"type": "adopted", "id": d.id, "name": d.name, "token": token})
        await self.journal.audit("device", "token replaced", user=user, ip=ip, device=d,
                                 result="sent to the online computer" if delivered else "computer must be set up again")
        self.publish(d)
        return token, delivered

    async def update_meta(self, device_id: str, changes: dict, *, user: dict, ip: str | None) -> Device:
        d = self.devices.get(device_id)
        if not d:
            raise KeyError("no such device")
        names = []
        for k in ("name", "color", "icon", "notes", "sort", "offline_alarm"):
            if k in changes and changes[k] is not None:
                v = changes[k]
                if k == "name":
                    v = str(v).strip()[:60] or d.name
                elif k in ("color", "icon"):
                    v = str(v)[:24] or None
                elif k == "notes":
                    v = str(v)[:500]
                elif k == "sort":
                    v = int(v)
                elif k == "offline_alarm":
                    v = bool(v)
                setattr(d, k, v)
                names.append(k)
        if names:
            await self._save(d, *names)
            if "name" in names:
                conn = self.lv(d).conn
                if conn is not None and d.proto == 2 and d.status == "adopted":
                    await conn.send({"type": "rename", "name": d.name})
            await self.journal.audit("device", "settings changed", user=user, ip=ip, device=d,
                                     detail={k: getattr(d, k) for k in names})
            self.publish(d)
        return d

    async def remove(self, device_id: str, *, purge: bool, user: dict, ip: str | None) -> None:
        d = self.devices.get(device_id)
        if not d:
            raise KeyError("no such device")
        conn = self.lv(d).conn
        if conn is not None:
            await conn.send({"type": "revoked", "msg": "removed from the webapp"})
            await conn.close(4403, "removed")
        await self.journal.audit("device", "removed" + (" with its history" if purge else ""), user=user, ip=ip,
                                 device=d)
        await self._forget(d)
        if purge:
            await self.history.delete_device(d.id)
            await self.journal.forget_device(d.id)
        await self.alarms.forget_device(d.id)

    async def _forget(self, d: Device) -> None:
        self.devices.pop(d.id, None)
        self.live.pop(d.id, None)
        if d.token_hash:
            self.by_token.pop(d.token_hash, None)
        await self.db.execute("DELETE FROM devices WHERE id = ?", (d.id,))
        self.hub.broadcast({"type": "device_removed", "id": d.id})

    # ------------------------------------------------------------ commands
    async def command(self, device_id: str, cmd: Any, args: Any, *, user: dict, ip: str | None) -> tuple[bool, str]:
        d = self.devices.get(device_id)
        if not d or d.status != "adopted":
            raise CommandError("No such device.")
        lv = self.lv(d)
        spec, clean = validate_command(d.schema, cmd, args, user["role"], self.s.update_refs)
        label = spec.get("label") or cmd
        detail = {"cmd": cmd, "args": clean}
        conn = lv.conn
        if conn is None or conn.closed or not lv.online:
            await self.journal.audit("cmd", label, user=user, ip=ip, device=d, detail=detail, ok=False,
                                     result="device offline")
            raise CommandError(f"{d.name} is offline.")
        if lv.remote is False and cmd != "sys.identify":
            await self.journal.audit("cmd", label, user=user, ip=ip, device=d, detail=detail, ok=False,
                                     result="web control is off on the computer")
            raise CommandError("Web control is switched off on the computer itself.")
        self._cmd_id += 1
        cid = self._cmd_id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        conn.pending[cid] = fut
        audit_id = await self.journal.audit("cmd", label, user=user, ip=ip, device=d, detail=detail)
        msg = {"type": "cmd", "id": cid, "cmd": cmd, "args": clean, "user": f"web {user['username']}"}
        msg.update({k: v for k, v in clean.items() if k not in msg})       # protocol v1 reads them here
        if not await conn.send(msg):
            conn.pending.pop(cid, None)
            await self.journal.finish(audit_id, False, "sending failed")
            raise CommandError("Sending to the device failed.")
        try:
            ack = await asyncio.wait_for(fut, CMD_TIMEOUT)
        except asyncio.TimeoutError:
            ack = {"ok": False, "msg": "no answer from the device within 10 s"}
        finally:
            conn.pending.pop(cid, None)
        ok, text = bool(ack.get("ok")), str(ack.get("msg") or "")[:300]
        await self.journal.finish(audit_id, ok, text)
        return ok, text

    # ------------------------------------------------------------ background
    async def watchdog(self) -> None:
        now = time.time()
        for d in list(self.devices.values()):
            lv = self.lv(d)
            if d.status != "adopted":
                if d.status == "pending" and lv.conn is None and d.last_seen and now - d.last_seen > 7 * 86400:
                    await self._forget(d)                       # stale join requests go away after a week
                continue
            if lv.online and now - lv.state_at > self.s.offline_s:
                lv.online = False
                self.publish(d)
            await self.alarms.device_status(d, lv.online)

    async def save_states(self) -> None:
        """Store each device's newest state (every minute and at shutdown)."""
        rows = []
        for d in self.devices.values():
            lv = self.lv(d)
            if d.status == "adopted" and lv.state is not None and lv.state_at > lv.saved_state:
                rows.append((d.id, lv.state_at, json.dumps(lv.state, separators=(",", ":"))))
                lv.saved_state = lv.state_at
        if rows:
            await self.db.executemany(
                "INSERT INTO last_state (device_id, ts, state) VALUES (?, ?, ?) "
                "ON CONFLICT(device_id) DO UPDATE SET ts = excluded.ts, state = excluded.state", rows)

    async def refresh_updates(self) -> None:
        await self.updates.refresh()
        for d in self.devices.values():
            if d.status == "adopted" and d.proto == 2:
                info = await self.updates.info(d.fw)
                if info != self.lv(d).update:
                    self.lv(d).update = info
                    self.publish(d)

    def online_count(self) -> int:
        return sum(1 for d in self.devices.values() if d.status == "adopted" and self.lv(d).online)

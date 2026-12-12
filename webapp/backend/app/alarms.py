"""Alarm engine, ISA-18.2 style.

An alarm is raised when its condition has held for `delay` seconds and stays in the list until it
is both cleared (condition gone, with hysteresis) and acknowledged. Shelving hides an alarm and its
notifications for a while without losing it. Conditions come from each device's schema (written next
to the PLC code), from rules an admin adds on any metric, and from the server itself (device offline)."""
from __future__ import annotations

import time
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Any

from .db import Database
from .hub import Hub
from .schema import ALARM_OPS, SEV_RANK, SEVERITIES
from .util import as_list, get_path, is_number, render

if TYPE_CHECKING:
    from .notify import Notifier

OFFLINE_DELAY_S = 20


@dataclass
class Alarm:
    key: str
    device_id: str | None
    rule: str
    sev: str
    text: str
    active: bool
    raised_at: float
    acked: bool = False
    acked_by: str | None = None
    acked_at: float | None = None
    cleared_at: float | None = None
    shelved_until: float | None = None
    shelved_by: str | None = None
    count: int = 1


def _truthy(v: Any) -> bool:            # Lua semantics: only nil and false are false
    return v is not None and v is not False


class AlarmEngine:
    def __init__(self, db: Database, hub: Hub):
        self.db, self.hub = db, hub
        self.notifier: Notifier | None = None
        self.device_name = lambda device_id: device_id or "server"
        self.alarms: dict[str, Alarm] = {}
        self.since: dict[str, float] = {}
        self.overrides: dict[str, dict] = {}
        self.custom: list[dict] = []
        self._dirty = False

    async def load(self) -> None:
        for r in await self.db.fetchall("SELECT * FROM alarms"):
            r["active"], r["acked"] = bool(r["active"]), bool(r["acked"])
            self.alarms[r["key"]] = Alarm(**r)
        self.overrides = {r["rule_key"]: r for r in await self.db.fetchall("SELECT * FROM alarm_overrides")}
        self.custom = await self.db.fetchall("SELECT * FROM alarm_rules")

    # ------------------------------------------------------------ evaluation
    @staticmethod
    def condition(op: str, v: Any, target: Any, hyst: float, active: bool) -> bool:
        if op == "truthy":
            return _truthy(v)
        if op == "falsy":
            return not _truthy(v)
        if op == "eq":
            return v == target
        if op == "ne":
            return v is not None and v != target
        if op == "in":
            return isinstance(target, list) and v in target
        if not (is_number(v) and is_number(target)):
            return False
        h = hyst if active else 0.0
        if op == "lt":
            return v < target + h
        if op == "le":
            return v <= target + h
        if op == "gt":
            return v > target - h
        if op == "ge":
            return v >= target - h
        return False

    async def evaluate(self, dev: Any, state: dict, metrics: dict) -> None:
        now = time.time()
        seen: set[str] = set()
        for rule in (dev.schema or {}).get("alarms", []):
            rk = f"{dev.id}:{rule['id']}"
            ov = self.overrides.get(rk) or {}
            if ov.get("disabled"):
                continue
            sev = ov.get("sev") or rule["sev"]
            if rule.get("each"):
                for i, el in enumerate(as_list(get_path(state, rule["each"]))):
                    if not isinstance(el, dict):
                        continue
                    name = el.get(rule["key"]) if rule.get("key") else i
                    key = f"{dev.id}|{rule['id']}|{name}"
                    seen.add(key)
                    await self._step(key, dev.id, rule["id"], sev, rule, get_path(el, rule["path"]),
                                     render(rule["text"], el, state), now)
            else:
                key = f"{dev.id}|{rule['id']}"
                seen.add(key)
                await self._step(key, dev.id, rule["id"], sev, rule, get_path(state, rule["path"]),
                                 render(rule["text"], state), now)
        for rule in self.custom:
            if rule["device_id"] != dev.id or not rule["enabled"]:
                continue
            key = f"{dev.id}|custom{rule['id']}"
            seen.add(key)
            v = metrics.get(rule["metric"]) if isinstance(metrics, dict) else None
            if v is None:
                continue                                    # no reading: leave it as it is
            text = rule["text"].replace("{value}", f"{v:.4g}")
            await self._step(key, dev.id, f"custom{rule['id']}", rule["sev"], rule, v, text, now)
        # alarms whose rule or element is gone (config changed, rule disabled) clear by themselves
        for key, a in list(self.alarms.items()):
            if a.device_id == dev.id and a.active and key not in seen and a.rule != "offline":
                await self._clear(key, a, now)
        self.flush()

    async def device_status(self, dev: Any, online: bool) -> None:
        """Called every second for every adopted device by the device manager's watchdog."""
        now = time.time()
        key = f"{dev.id}|offline"
        if not dev.offline_alarm:
            a = self.alarms.get(key)
            if a and a.active:
                await self._clear(key, a, now)
            self.since.pop(key, None)
        else:
            rule = {"op": "truthy", "value": None, "hyst": 0, "delay": OFFLINE_DELAY_S}
            await self._step(key, dev.id, "offline", "warning", rule, not online, f"{dev.name} is offline", now)
        self.flush()

    async def _step(self, key: str, device_id: str | None, rule_id: str, sev: str, rule: dict, value: Any,
                    text: str, now: float) -> None:
        a = self.alarms.get(key)
        active = bool(a and a.active)
        cond = self.condition(rule.get("op", "truthy"), value, rule.get("value"), float(rule.get("hyst") or 0), active)
        if cond:
            if active:
                if a.text != text or a.sev != sev:
                    a.text, a.sev = text, sev
                    await self._save(a)
                return
            since = self.since.setdefault(key, now)
            if now - since < float(rule.get("delay") or 0):
                return
            if a is None:
                a = Alarm(key=key, device_id=device_id, rule=rule_id, sev=sev, text=text, active=True, raised_at=now)
                self.alarms[key] = a
            else:                                           # came back before it was acknowledged
                a.active, a.acked, a.acked_by, a.acked_at = True, False, None, None
                a.raised_at, a.cleared_at, a.sev, a.text, a.count = now, None, sev, text, a.count + 1
            await self._save(a)
            await self._log(a, "raised")
            if self.notifier and not self._shelved(a, now):
                await self.notifier.alarm(a, self.device_name(device_id), "raised")
        else:
            self.since.pop(key, None)
            if active:
                await self._clear(key, a, now)

    async def _clear(self, key: str, a: Alarm, now: float) -> None:
        a.active, a.cleared_at = False, now
        self.since.pop(key, None)
        await self._log(a, "cleared")
        if a.acked:
            await self._drop(key)
        else:
            await self._save(a)
        if self.notifier and a.sev == "critical" and not self._shelved(a, now):
            await self.notifier.alarm(a, self.device_name(a.device_id), "cleared")

    @staticmethod
    def _shelved(a: Alarm, now: float) -> bool:
        return bool(a.shelved_until and a.shelved_until > now)

    # ------------------------------------------------------------ persistence
    async def _save(self, a: Alarm) -> None:
        d = asdict(a)
        d["active"], d["acked"] = int(a.active), int(a.acked)
        cols = list(d)
        await self.db.execute(
            f"INSERT OR REPLACE INTO alarms ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
            [d[c] for c in cols])
        self._dirty = True

    async def _drop(self, key: str) -> None:
        self.alarms.pop(key, None)
        await self.db.execute("DELETE FROM alarms WHERE key = ?", (key,))
        self._dirty = True

    async def _log(self, a: Alarm, event: str, user: str | None = None) -> None:
        await self.db.execute(
            "INSERT INTO alarm_log (ts, key, device_id, sev, event, text, user) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (time.time(), a.key, a.device_id, a.sev, event, a.text, user))

    # ------------------------------------------------------------ operator actions
    async def ack(self, keys: list[str] | None, user: str) -> int:
        n, now = 0, time.time()
        for key in list(self.alarms) if keys is None else keys:
            a = self.alarms.get(key)
            if not a or a.acked:
                continue
            a.acked, a.acked_by, a.acked_at = True, user, now
            await self._log(a, "acknowledged", user)
            if a.active:
                await self._save(a)
            else:
                await self._drop(key)
            n += 1
        self.flush()
        return n

    async def shelve(self, key: str, minutes: float | None, user: str) -> bool:
        a = self.alarms.get(key)
        if not a:
            return False
        if minutes:
            a.shelved_until, a.shelved_by = time.time() + minutes * 60, user
            await self._log(a, f"shelved {minutes:g} min", user)
        else:
            a.shelved_until, a.shelved_by = None, None
            await self._log(a, "unshelved", user)
        await self._save(a)
        self.flush()
        return True

    async def forget_device(self, device_id: str) -> None:
        for key, a in list(self.alarms.items()):
            if a.device_id == device_id:
                await self._drop(key)
                self.since.pop(key, None)
        self.custom = [r for r in self.custom if r["device_id"] != device_id]
        await self.db.execute("DELETE FROM alarm_rules WHERE device_id = ?", (device_id,))
        await self.db.execute("DELETE FROM alarm_overrides WHERE rule_key LIKE ?", (f"{device_id}:%",))
        self.overrides = {k: v for k, v in self.overrides.items() if not k.startswith(f"{device_id}:")}
        self.flush()

    # ------------------------------------------------------------ rules (admin)
    async def set_override(self, rule_key: str, disabled: bool, sev: str | None) -> None:
        if sev not in SEVERITIES:
            sev = None
        if not disabled and sev is None:
            self.overrides.pop(rule_key, None)
            await self.db.execute("DELETE FROM alarm_overrides WHERE rule_key = ?", (rule_key,))
        else:
            self.overrides[rule_key] = {"rule_key": rule_key, "disabled": int(disabled), "sev": sev}
            await self.db.execute("INSERT OR REPLACE INTO alarm_overrides (rule_key, disabled, sev) VALUES (?, ?, ?)",
                                  (rule_key, int(disabled), sev))

    async def add_rule(self, r: dict, user: str) -> dict:
        if r["op"] not in ALARM_OPS or r["sev"] not in SEVERITIES:
            raise ValueError("bad rule")
        cur = await self.db.execute(
            "INSERT INTO alarm_rules (device_id, metric, op, value, hyst, delay, sev, text, enabled, created_at, created_by)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
            (r["device_id"], r["metric"], r["op"], r["value"], r.get("hyst", 0), r.get("delay", 0), r["sev"], r["text"],
             time.time(), user))
        row = await self.db.fetchone("SELECT * FROM alarm_rules WHERE id = ?", (cur.lastrowid,))
        self.custom.append(row)
        return row

    async def update_rule(self, rule_id: int, fields: dict) -> dict | None:
        allowed = {k: v for k, v in fields.items() if k in ("op", "value", "hyst", "delay", "sev", "text", "enabled")}
        if not allowed:
            return None
        sets = ", ".join(f"{k} = ?" for k in allowed)
        await self.db.execute(f"UPDATE alarm_rules SET {sets} WHERE id = ?", [*allowed.values(), rule_id])
        row = await self.db.fetchone("SELECT * FROM alarm_rules WHERE id = ?", (rule_id,))
        self.custom = [row if r["id"] == rule_id else r for r in self.custom] if row else self.custom
        return row

    async def delete_rule(self, rule_id: int) -> None:
        self.custom = [r for r in self.custom if r["id"] != rule_id]
        await self.db.execute("DELETE FROM alarm_rules WHERE id = ?", (rule_id,))
        for key, a in list(self.alarms.items()):
            if a.rule == f"custom{rule_id}":
                await self._drop(key)
        self.flush()

    # ------------------------------------------------------------ views
    def listing(self) -> list[dict]:
        now = time.time()
        out = []
        for a in self.alarms.values():
            d = asdict(a)
            d["device_name"] = self.device_name(a.device_id)
            d["shelved"] = self._shelved(a, now)
            out.append(d)
        out.sort(key=lambda d: (not d["active"] or d["shelved"], d["acked"], -SEV_RANK.get(d["sev"], 0),
                                -d["raised_at"]))
        return out

    def counts(self) -> dict:
        now = time.time()
        c = {"critical": 0, "warning": 0, "info": 0, "unacked": 0, "shelved": 0}
        for a in self.alarms.values():
            if self._shelved(a, now):
                c["shelved"] += 1
                continue
            if a.active:
                c[a.sev] = c.get(a.sev, 0) + 1
            if not a.acked:
                c["unacked"] += 1
        return c

    def flush(self) -> None:
        if self._dirty:
            self._dirty = False
            self.hub.broadcast({"type": "alarms", "alarms": self.listing(), "counts": self.counts()})

    async def history(self, before: float | None, limit: int, device: str | None) -> list[dict]:
        q, p = "SELECT * FROM alarm_log WHERE 1=1", []
        if before:
            q += " AND ts < ?"
            p.append(before)
        if device:
            q += " AND device_id = ?"
            p.append(device)
        q += " ORDER BY ts DESC, id DESC LIMIT ?"
        p.append(limit)
        rows = await self.db.fetchall(q, p)
        for r in rows:
            r["device_name"] = self.device_name(r["device_id"])
        return rows

    async def tick(self) -> None:
        """Shelving that ran out: show the alarm again (and notify if it is still active)."""
        now = time.time()
        for a in list(self.alarms.values()):
            if a.shelved_until and a.shelved_until <= now:
                a.shelved_until, a.shelved_by = None, None
                await self._save(a)
                await self._log(a, "shelve expired")
                if a.active and not a.acked and self.notifier:
                    await self.notifier.alarm(a, self.device_name(a.device_id), "raised")
        self.flush()

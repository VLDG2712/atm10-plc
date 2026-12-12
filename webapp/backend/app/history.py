"""History of every device metric in three tiers:
raw (one value per HISTORY_RAW_S slot, 48 h), 1-minute and 1-hour min/avg/max (30 days / 2 years).
Rollups are built in memory as samples arrive, and everything is written in one transaction every
few seconds, so the SD card / SSD of a Pi sees a handful of writes, not one per value.
All timestamps sit on a shared grid, so series from different devices line up in one chart."""
from __future__ import annotations

import re
import time
from typing import Any

from .config import Settings
from .db import Database
from .util import is_number

_KEY = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
MAX_KEYS_PER_DEVICE = 256


class Recorder:
    def __init__(self, db: Database, settings: Settings):
        self.db, self.s = db, settings
        self.raw_s = settings.history_raw_s
        self.sids: dict[tuple[str, str], int] = {}
        self.keys_per_device: dict[str, int] = {}
        self.raw: dict[tuple[int, int], float] = {}
        self.acc_m: dict[int, list] = {}
        self.acc_h: dict[int, list] = {}
        self.out_m: list[tuple] = []
        self.out_h: list[tuple] = []

    async def load(self) -> None:
        for r in await self.db.fetchall("SELECT id, device_id, key FROM series"):
            self.sids[(r["device_id"], r["key"])] = r["id"]
            self.keys_per_device[r["device_id"]] = self.keys_per_device.get(r["device_id"], 0) + 1

    async def _sid(self, device_id: str, key: str) -> int | None:
        k = (device_id, key)
        sid = self.sids.get(k)
        if sid is not None:
            return sid
        if self.keys_per_device.get(device_id, 0) >= MAX_KEYS_PER_DEVICE:
            return None

        def go(c):
            c.execute("INSERT OR IGNORE INTO series (device_id, key) VALUES (?, ?)", k)
            return c.execute("SELECT id FROM series WHERE device_id = ? AND key = ?", k).fetchone()[0]
        sid = await self.db.run(go)
        self.sids[k] = sid
        self.keys_per_device[device_id] = self.keys_per_device.get(device_id, 0) + 1
        return sid

    async def ingest(self, device_id: str, metrics: Any, t: float | None = None) -> None:
        if not isinstance(metrics, dict):
            return
        t = t or time.time()
        slot = int(t // self.raw_s) * self.raw_s
        m_slot, h_slot = int(t // 60) * 60, int(t // 3600) * 3600
        for key, v in metrics.items():
            if isinstance(v, bool):
                v = 1.0 if v else 0.0
            if not is_number(v) or not _KEY.match(str(key)):
                continue
            sid = await self._sid(device_id, str(key))
            if sid is None:
                continue
            v = float(v)
            self.raw[(sid, slot)] = v
            self._acc(self.acc_m, self.out_m, sid, m_slot, v)
            self._acc(self.acc_h, self.out_h, sid, h_slot, v)

    @staticmethod
    def _acc(acc: dict[int, list], out: list, sid: int, slot: int, v: float) -> None:
        a = acc.get(sid)
        if a is None or a[0] != slot:
            if a is not None:
                out.append((sid, a[0], a[1] / a[2], a[3], a[4]))
            acc[sid] = [slot, v, 1, v, v]
        else:
            a[1] += v
            a[2] += 1
            if v < a[3]:
                a[3] = v
            if v > a[4]:
                a[4] = v

    async def flush(self, final: bool = False) -> None:
        raw = [(sid, ts, v) for (sid, ts), v in self.raw.items()]
        self.raw = {}
        m, self.out_m = self.out_m, []
        h, self.out_h = self.out_h, []
        if final:                                   # shutting down: keep the open buckets too
            m += [(sid, a[0], a[1] / a[2], a[3], a[4]) for sid, a in self.acc_m.items()]
            h += [(sid, a[0], a[1] / a[2], a[3], a[4]) for sid, a in self.acc_h.items()]
        if not (raw or m or h):
            return

        def go(c):
            c.execute("BEGIN")
            try:
                c.executemany("INSERT OR REPLACE INTO hist_raw (series_id, ts, v) VALUES (?, ?, ?)", raw)
                c.executemany("INSERT OR REPLACE INTO hist_1m (series_id, ts, avg, min, max) VALUES (?, ?, ?, ?, ?)", m)
                c.executemany("INSERT OR REPLACE INTO hist_1h (series_id, ts, avg, min, max) VALUES (?, ?, ?, ?, ?)", h)
                c.execute("COMMIT")
            except Exception:
                c.execute("ROLLBACK")
                raise
        await self.db.run(go)

    async def prune(self) -> None:
        t = time.time()
        await self.db.execute("DELETE FROM hist_raw WHERE ts < ?", (int(t - self.s.keep_raw_h * 3600),))
        await self.db.execute("DELETE FROM hist_1m WHERE ts < ?", (int(t - self.s.keep_1m_d * 86400),))
        await self.db.execute("DELETE FROM hist_1h WHERE ts < ?", (int(t - self.s.keep_1h_d * 86400),))

    async def delete_device(self, device_id: str) -> None:
        sids = [sid for (dev, _), sid in self.sids.items() if dev == device_id]
        for k in [k for k in self.sids if k[0] == device_id]:
            del self.sids[k]
        self.keys_per_device.pop(device_id, None)
        for sid in sids:
            self.acc_m.pop(sid, None)
            self.acc_h.pop(sid, None)
        self.raw = {k: v for k, v in self.raw.items() if k[0] not in sids}

        def go(c):
            c.execute("BEGIN")
            for tbl in ("hist_raw", "hist_1m", "hist_1h"):
                c.execute(f"DELETE FROM {tbl} WHERE series_id IN (SELECT id FROM series WHERE device_id = ?)",
                          (device_id,))
            c.execute("DELETE FROM series WHERE device_id = ?", (device_id,))
            c.execute("COMMIT")
        await self.db.run(go)

    def series_list(self) -> list[dict]:
        return [{"id": sid, "device_id": dev, "key": key} for (dev, key), sid in sorted(self.sids.items())]

    # ------------------------------------------------------------ queries
    def pick_tier(self, t0: float, t1: float, max_points: int) -> tuple[str, int]:
        now = time.time()
        span = max(1.0, t1 - t0)
        if span / self.raw_s <= max_points * 1.25 and t0 >= now - self.s.keep_raw_h * 3600:
            return "raw", self.raw_s
        if span / 60 <= max_points * 1.25 and t0 >= now - self.s.keep_1m_d * 86400:
            return "1m", 60
        return "1h", 3600

    async def query(self, sids: list[int], t0: float, t1: float, max_points: int = 1500) -> dict:
        tier, step = self.pick_tier(t0, t1, max_points)
        sids = [s for s in sids if isinstance(s, int)][:16]
        if not sids:
            return {"tier": tier, "step": step, "t": [], "series": {}}
        marks = ",".join("?" * len(sids))
        lo, hi = int(t0 // step) * step, int(t1)
        if tier == "raw":
            rows = await self.db.fetchall(
                f"SELECT series_id AS s, ts, v AS avg, v AS min, v AS max FROM hist_raw "
                f"WHERE series_id IN ({marks}) AND ts BETWEEN ? AND ? ORDER BY ts", [*sids, lo, hi])
            pending = [(sid, ts, v, v, v) for (sid, ts), v in self.raw.items() if sid in sids and lo <= ts <= hi]
        else:
            tbl = "hist_1m" if tier == "1m" else "hist_1h"
            rows = await self.db.fetchall(
                f"SELECT series_id AS s, ts, avg, min, max FROM {tbl} "
                f"WHERE series_id IN ({marks}) AND ts BETWEEN ? AND ? ORDER BY ts", [*sids, lo, hi])
            acc, out = (self.acc_m, self.out_m) if tier == "1m" else (self.acc_h, self.out_h)
            pending = [r for r in out if r[0] in sids and lo <= r[1] <= hi]
            pending += [(sid, a[0], a[1] / a[2], a[3], a[4]) for sid, a in acc.items() if sid in sids and lo <= a[0] <= hi]
        points: dict[int, dict[int, tuple[float, float, float]]] = {}
        for r in rows:
            points.setdefault(r["ts"], {})[r["s"]] = (r["avg"], r["min"], r["max"])
        for sid, ts, avg, mn, mx in pending:
            points.setdefault(ts, {})[sid] = (avg, mn, mx)
        ts_sorted = sorted(points)
        series: dict[str, dict[str, list]] = {}
        for sid in sids:
            avg = [points[t].get(sid, (None, None, None))[0] for t in ts_sorted]
            entry: dict[str, list] = {"v": avg}
            if tier != "raw":
                entry["min"] = [points[t].get(sid, (None, None, None))[1] for t in ts_sorted]
                entry["max"] = [points[t].get(sid, (None, None, None))[2] for t in ts_sorted]
            series[str(sid)] = entry
        return {"tier": tier, "step": step, "t": ts_sorted, "series": series}

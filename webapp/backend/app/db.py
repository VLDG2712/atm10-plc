"""SQLite on one connection, used from one worker thread, so the event loop never waits on disk
and writes never collide. WAL keeps reads cheap; migrations go by PRAGMA user_version."""
from __future__ import annotations

import asyncio
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Iterable

MIGRATIONS: list[str] = [
    # 1: initial schema
    """
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display TEXT NOT NULL DEFAULT '',
      pw_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('viewer', 'operator', 'admin')),
      disabled INTEGER NOT NULL DEFAULT 0,
      prefs TEXT NOT NULL DEFAULT '{}',
      created_at REAL NOT NULL,
      last_login_at REAL,
      pw_changed_at REAL
    );

    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at REAL NOT NULL,
      last_seen_at REAL NOT NULL,
      expires_at REAL NOT NULL,
      idle_s REAL NOT NULL,
      ip TEXT,
      ua TEXT
    );
    CREATE INDEX sessions_user ON sessions(user_id);

    CREATE TABLE devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'custom',
      status TEXT NOT NULL CHECK (status IN ('pending', 'adopted', 'rejected')),
      token_hash TEXT UNIQUE,
      token_hint TEXT,
      iid TEXT,
      replaces TEXT,
      cid INTEGER,
      label TEXT,
      proto INTEGER,
      fw TEXT NOT NULL DEFAULT '{}',
      caps TEXT NOT NULL DEFAULT '[]',
      schema TEXT,
      color TEXT,
      icon TEXT,
      notes TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,
      legacy INTEGER NOT NULL DEFAULT 0,
      offline_alarm INTEGER NOT NULL DEFAULT 1,
      created_at REAL NOT NULL,
      adopted_at REAL,
      last_seen REAL,
      last_ip TEXT
    );
    CREATE INDEX devices_iid ON devices(iid);

    CREATE TABLE audit (
      id INTEGER PRIMARY KEY,
      ts REAL NOT NULL,
      kind TEXT NOT NULL,
      action TEXT NOT NULL,
      user_id INTEGER,
      username TEXT,
      ip TEXT,
      device_id TEXT,
      device_name TEXT,
      detail TEXT,
      ok INTEGER,
      result TEXT
    );
    CREATE INDEX audit_ts ON audit(ts);

    CREATE TABLE device_events (
      id INTEGER PRIMARY KEY,
      device_id TEXT NOT NULL,
      ts REAL NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX device_events_dev ON device_events(device_id, ts);

    CREATE TABLE series (
      id INTEGER PRIMARY KEY,
      device_id TEXT NOT NULL,
      key TEXT NOT NULL,
      UNIQUE (device_id, key)
    );
    CREATE TABLE hist_raw (series_id INTEGER NOT NULL, ts INTEGER NOT NULL, v REAL NOT NULL,
                           PRIMARY KEY (series_id, ts)) WITHOUT ROWID;
    CREATE TABLE hist_1m (series_id INTEGER NOT NULL, ts INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL,
                          max REAL NOT NULL, PRIMARY KEY (series_id, ts)) WITHOUT ROWID;
    CREATE TABLE hist_1h (series_id INTEGER NOT NULL, ts INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL,
                          max REAL NOT NULL, PRIMARY KEY (series_id, ts)) WITHOUT ROWID;

    CREATE TABLE alarm_rules (
      id INTEGER PRIMARY KEY,
      device_id TEXT NOT NULL,
      metric TEXT NOT NULL,
      op TEXT NOT NULL,
      value REAL NOT NULL,
      hyst REAL NOT NULL DEFAULT 0,
      delay REAL NOT NULL DEFAULT 0,
      sev TEXT NOT NULL,
      text TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at REAL NOT NULL,
      created_by TEXT
    );
    CREATE TABLE alarm_overrides (
      rule_key TEXT PRIMARY KEY,
      disabled INTEGER NOT NULL DEFAULT 0,
      sev TEXT
    );
    CREATE TABLE alarms (
      key TEXT PRIMARY KEY,
      device_id TEXT,
      rule TEXT NOT NULL,
      sev TEXT NOT NULL,
      text TEXT NOT NULL,
      active INTEGER NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0,
      acked_by TEXT,
      acked_at REAL,
      raised_at REAL NOT NULL,
      cleared_at REAL,
      shelved_until REAL,
      shelved_by TEXT,
      count INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE alarm_log (
      id INTEGER PRIMARY KEY,
      ts REAL NOT NULL,
      key TEXT NOT NULL,
      device_id TEXT,
      sev TEXT,
      event TEXT NOT NULL,
      text TEXT,
      user TEXT
    );
    CREATE INDEX alarm_log_ts ON alarm_log(ts);

    CREATE TABLE push_subs (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      ua TEXT,
      min_sev TEXT NOT NULL DEFAULT 'warning',
      created_at REAL NOT NULL
    );
    """,
    # 2: the last state of each device, so a restarted server shows last known values (marked offline)
    """
    CREATE TABLE last_state (
      device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
      ts REAL NOT NULL,
      state TEXT NOT NULL
    );
    """,
]


class Database:
    def __init__(self, path: Path | str):
        self.path = str(path)
        self._ex = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sqlite")
        self.conn: sqlite3.Connection | None = None

    async def run(self, fn: Callable[[sqlite3.Connection], Any]) -> Any:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._ex, lambda: fn(self.conn))

    def _open(self) -> None:
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=5000")
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        for i, script in enumerate(MIGRATIONS[version:], start=version + 1):
            conn.execute("BEGIN")
            try:
                for stmt in _split(script):
                    conn.execute(stmt)
                conn.execute(f"PRAGMA user_version={i}")
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        self.conn = conn

    async def open(self) -> None:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(self._ex, self._open)

    async def close(self) -> None:
        if self.conn is not None:
            await self.run(lambda c: c.close())
            self.conn = None
        self._ex.shutdown(wait=True)

    # ------------------------------------------------------------ helpers
    async def execute(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        return await self.run(lambda c: c.execute(sql, tuple(params)))

    async def executemany(self, sql: str, rows: list[tuple]) -> None:
        if not rows:
            return

        def go(c: sqlite3.Connection) -> None:
            c.execute("BEGIN")
            try:
                c.executemany(sql, rows)
                c.execute("COMMIT")
            except Exception:
                c.execute("ROLLBACK")
                raise
        await self.run(go)

    async def fetchone(self, sql: str, params: Iterable[Any] = ()) -> dict | None:
        def go(c: sqlite3.Connection):
            r = c.execute(sql, tuple(params)).fetchone()
            return dict(r) if r else None
        return await self.run(go)

    async def fetchall(self, sql: str, params: Iterable[Any] = ()) -> list[dict]:
        return await self.run(lambda c: [dict(r) for r in c.execute(sql, tuple(params)).fetchall()])

    async def tx(self, fn: Callable[[sqlite3.Connection], Any]) -> Any:
        def go(c: sqlite3.Connection):
            c.execute("BEGIN IMMEDIATE")
            try:
                r = fn(c)
                c.execute("COMMIT")
                return r
            except Exception:
                c.execute("ROLLBACK")
                raise
        return await self.run(go)

    # settings table: JSON values
    async def get_setting(self, key: str, default: Any = None) -> Any:
        row = await self.fetchone("SELECT value FROM settings WHERE key = ?", (key,))
        return json.loads(row["value"]) if row else default

    async def set_setting(self, key: str, value: Any) -> None:
        await self.execute("INSERT INTO settings (key, value) VALUES (?, ?) "
                           "ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, json.dumps(value)))


def _split(script: str) -> list[str]:
    """Split a migration script into statements (no semicolons inside our statements)."""
    return [s.strip() for s in script.split(";") if s.strip()]

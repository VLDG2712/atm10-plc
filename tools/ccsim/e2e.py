#!/usr/bin/env python3
"""End-to-end test: the real webapp server and the real PLC programs (in ccsim), no Minecraft.

Starts the backend on a free port with a throwaway database, runs chem-plc, fusion-plc,
celestial and item-farm in the simulator with the join key, approves them, sends commands and checks the
PLCs' answers, the reactor start sequence, a remote reboot, history and the audit trail.
Exits non-zero on the first failure. Used by CI; run it locally with:

    pip install -r webapp/backend/requirements-dev.txt
    (cd webapp/frontend && npm ci && npm run build)    # optional: also checks the UI is served
    python3 tools/ccsim/e2e.py
"""
from __future__ import annotations

import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
PASSWORD = "e2e correct horse battery"
STEP_TIMEOUT = 60


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(what: str, check, timeout: float = STEP_TIMEOUT, every: float = 0.5):
    end = time.time() + timeout
    while time.time() < end:
        result = check()
        if result:
            return result
        time.sleep(every)
    raise AssertionError(f"timed out waiting for {what}")


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atm10-e2e-"))
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = {**os.environ, "DATA_DIR": str(tmp / "data"), "ADMIN_PASSWORD": PASSWORD, "UPDATE_CHECK": "0",
           "SCRYPT_N": "16384", "STATIC_DIR": str(ROOT / "webapp/frontend/dist")}
    procs: list[subprocess.Popen] = []
    logs = {name: open(tmp / f"{name}.log", "w+") for name in ("server", "ccsim")}
    try:
        procs.append(subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:create_app", "--factory", "--host", "127.0.0.1", "--port", str(port)],
            cwd=ROOT / "webapp/backend", env=env, stdout=logs["server"], stderr=subprocess.STDOUT))
        c = httpx.Client(base_url=base, headers={"origin": base}, timeout=20)

        def healthy():
            try:
                return c.get("/healthz").status_code == 200
            except httpx.HTTPError:
                return False
        wait_for("the server", healthy)
        ok("server up")
        c.post("/api/auth/login", json={"username": "admin", "password": PASSWORD}).raise_for_status()
        if (ROOT / "webapp/frontend/dist/index.html").exists():
            r = c.get("/devices/anything")
            assert r.status_code == 200 and "<div id=\"root\"" in r.text, "the web UI is not served"
            ok("web UI served")
        key = c.get("/api/adoption").json()["join_key"]

        procs.append(subprocess.Popen(
            [sys.executable, str(ROOT / "tools/ccsim/ccsim.py"), "--url", f"ws://127.0.0.1:{port}/ws/plc", "--key", key,
             "--state-dir", str(tmp / "ccsim"), "--fresh", "--seconds", "600", "--quiet"],
            cwd=ROOT, stdout=logs["ccsim"], stderr=subprocess.STDOUT))

        pending = wait_for("4 computers asking to join",
                           lambda: (p := [d for d in c.get("/api/devices").json() if d["status"] == "pending"]) and len(p) >= 4 and p)
        assert {d["role"] for d in pending} == {"chem-plc", "fusion-plc", "celestial", "item-farm"}, [d["role"] for d in pending]
        for d in pending:
            c.post(f"/api/devices/{d['id']}/adopt", json={}).raise_for_status()
        devs = wait_for("4 approved computers online", lambda: (
            d := {x["role"]: x for x in c.get("/api/devices").json() if x["status"] == "adopted" and x["online"] and x["state"]}
        ) and len(d) == 4 and d)
        ok("join, approve, data flowing")
        chem, fus, cel, farm = devs["chem-plc"], devs["fusion-plc"], devs["celestial"], devs["item-farm"]

        def cmd(dev, name, expect_ok=True, **args):
            r = c.post(f"/api/devices/{dev['id']}/command", json={"cmd": name, "args": args or None}).json()
            assert r["ok"] is expect_ok, f"{dev['name']} {name} {args}: {r}"
            return r

        cmd(chem, "set_mode", machine=1, mode="OFF")
        cmd(chem, "set_mode", machine=1, mode="AUTO")
        cmd(chem, "set_limits", machine=2, low=0.25, high=0.85)
        msg = cmd(chem, "set_limits", expect_ok=False, machine=2, low=0.80, high=0.82)["msg"]
        cmd(chem, "set_tuning", hh=0.97, stale_s=6)
        cmd(chem, "sys.identify")
        r = c.post(f"/api/devices/{chem['id']}/command", json={"cmd": "set_mode", "args": {"machine": 1, "mode": "BOOM"}}).json()
        assert not r["ok"], "the server let an invalid argument through"
        ok(f"chem commands (PLC refused bad limits: {msg!r})")

        cmd(fus, "set_mode", mode="HAND")
        cmd(fus, "set_hand_rate", rate=20)
        cmd(fus, "start")
        seen: list[str] = []

        def running():
            st = c.get(f"/api/devices/{fus['id']}").json()["state"] or {}
            if not seen or seen[-1] != st.get("state"):
                seen.append(st.get("state"))
            return st.get("state") == "RUNNING" and st.get("rate", 0) >= 10
        wait_for("the reactor to run", running, timeout=90)
        ok("reactor start sequence: " + " > ".join(s for s in seen if s))

        cmd(farm, "set_stock", item=1, target=600, low=500, batch=50)
        msg = cmd(farm, "set_stock", expect_ok=False, item=1, target=100, low=200, batch=10)["msg"]
        cmd(farm, "set_mode", item=2, mode="OFF")
        cmd(farm, "craft", item=3, count=5)

        def farm_ok():
            st = c.get(f"/api/devices/{farm['id']}").json()["state"] or {}
            items = st.get("items") or []
            return (st.get("me") or {}).get("ok") and len(items) == 3 and items[0]["target"] == 600 \
                and items[1]["state"] == "OFF" and (st.get("plc") or {}).get("requests", 0) >= 1 and items
        items = wait_for("the item farm to apply settings and craft", farm_ok, timeout=30)

        def chem_sees_farm():
            st = c.get(f"/api/devices/{chem['id']}").json()["state"] or {}
            ms = {m["name"]: m for m in st.get("machines") or []}
            return ((st.get("links") or {}).get("FARM") or {}).get("ok") and ms.get("Sulfuric line", {}).get("items")
        wait_for("the chem PLC to get item stock over the PLC link", chem_sees_farm, timeout=30)
        ok("item farm: stock levels, mode, AE2 crafting, stock on the PLC link (" + ", ".join(f"{i['name']} {i['stock']}" for i in items)
           + f"; refused bad levels: {msg!r})")

        cmd(cel, "sys.reboot")
        wait_for("the celestial station to go offline", lambda: not c.get(f"/api/devices/{cel['id']}").json()["online"], timeout=20, every=0.2)
        wait_for("the celestial station to come back", lambda: c.get(f"/api/devices/{cel['id']}").json()["online"], timeout=40)
        ok("remote reboot")

        series = c.get("/api/history/series").json()
        assert len(series) >= 20, f"only {len(series)} history series"
        ids = ",".join(str(s["id"]) for s in series[:3])
        h = wait_for("history points", lambda: (r := c.get(f"/api/history?ids={ids}&from={time.time() - 600}").json()) and len(r["t"]) >= 2 and r, timeout=30)
        ok(f"history: {len(series)} series, {len(h['t'])} points")

        audit = c.get("/api/audit?limit=100").json()
        cmds = [a for a in audit if a["kind"] == "cmd"]
        assert cmds and all(a["ok"] is not None for a in cmds), "a command in the audit trail has no result"
        events = c.get("/api/events?limit=200").json()
        assert any("START" in e["text"] or "mode" in e["text"] for e in events), "no PLC events recorded"
        ok(f"audit trail ({len(cmds)} commands) and PLC events ({len(events)})")
        print("\nall end-to-end checks passed")
        return 0
    except Exception as e:  # noqa: BLE001 - print the logs for any failure
        print(f"\nFAILED: {e}\n")
        for name, f in logs.items():
            f.flush()
            f.seek(0)
            print(f"----- {name} log (last 40 lines) -----")
            print("".join(f.readlines()[-40:]))
        return 1
    finally:
        for p in reversed(procs):
            p.terminate()
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()


def ok(text: str) -> None:
    print(f"ok  {text}", flush=True)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""ccsim — runs the real atm10-plc Lua programs outside Minecraft, against a small simulated plant.

    pip install lupa websockets
    python3 tools/ccsim/ccsim.py --url ws://127.0.0.1:8080/ws/plc --key atj_...

The chem PLC, fusion PLC, celestial station and item farm run unmodified (Lua 5.2, like CC:Tweaked's Cobalt VM)
on top of ccenv.lua. Tanks, machines, the fusion reactor, power storage and game time are simulated
in Python, tank transmitters and an AE2 system behind an ME Bridge too. The computers connect to the webapp exactly like in the game, so
this is both the end-to-end test of the web link and a plant to develop the webapp against.

Each computer keeps its files in --state-dir (like a world save), so an adopted computer stays
adopted across runs. --fresh starts over.
"""
from __future__ import annotations

import argparse
import heapq
import importlib.util
import json
import math
import queue
import random
import shutil
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

import lupa.lua52 as lua52
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect as ws_connect

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SIDES = ("top", "bottom", "left", "right", "front", "back")


def load_manifest_tool():
    spec = importlib.util.spec_from_file_location("manifest_tool", ROOT / "tools" / "manifest.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ====================================================================== the simulated world
class World:
    """Tanks + machines (from the chem PLC's config.lua), fusion reactor, power, game time."""

    def __init__(self, chem_cfg: dict, seed: int = 7, day_minutes: float = 8.0):
        rnd = random.Random(seed)
        self.rnd = rnd
        self.cap = 1_024_000.0
        self.tanks: dict[str, dict] = {}
        chems = {"H2": "hydrogen", "O2": "oxygen", "CL2": "chlorine", "NA": "sodium", "HCL": "hydrogen_chloride",
                 "H2SO4": "sulfuric_acid", "HF": "hydrofluoric_acid", "UF6": "uranium_hexafluoride",
                 "D2": "deuterium", "T2": "tritium"}
        for t in chem_cfg["tanks"]:
            tag = t["tag"]
            self.tanks[tag] = {"amount": self.cap * rnd.uniform(0.32, 0.86), "chem": f"mekanism:{chems.get(tag, tag.lower())}",
                               "drain": rnd.uniform(0.0022, 0.0042), "ok": True}
        self.machines = []
        for p in chem_cfg["producers"]:
            relays = p["out"].get("relay")
            relays = relays if isinstance(relays, list) else [relays]
            self.machines.append({"name": p["name"], "relays": relays, "tags": p["tags"],
                                  "needs": list((p.get("needs") or {}).keys()), "rate": rnd.uniform(0.0065, 0.0095)})
        self.relays: dict[str, dict[str, bool]] = {}          # relay name -> side -> on
        # fusion
        self.f = {"ignited": False, "plasma": 300.0, "case": 300.0, "rate": 0, "laser": 0.35, "storage": 0.55,
                  "prod": 0.0}
        self.ign_temp = 1.0e8
        self.laser_relay = "redstone_relay_7@fusion"
        # game time (hours); one game day = day_minutes real minutes
        self.game = 16.5
        self.day = 412
        self.hours_per_s = 24.0 / (day_minutes * 60.0)
        self.estop = {"chem": False, "fusion": False}
        self.celestial_out = False
        self.t = time.time()

    def relay_on(self, name: str) -> bool:
        return any(self.relays.get(name, {}).values())

    def level(self, tag: str) -> float:
        return self.tanks[tag]["amount"] / self.cap

    def step(self) -> None:
        now = time.time()
        dt = min(now - self.t, 1.0)
        self.t = now
        if dt <= 0:
            return
        # demand from the rest of the base
        for t in self.tanks.values():
            t["amount"] = max(0.0, t["amount"] - self.cap * t["drain"] * dt)
        # machines on the chem PLC's relays
        for m in self.machines:
            if not any(self.relay_on(f"{r}@chem") for r in m["relays"] if r):
                continue
            if any(self.level(n) < 0.02 for n in m["needs"] if n in self.tanks):
                continue
            for n in m["needs"]:
                if n in self.tanks:
                    self.tanks[n]["amount"] = max(0.0, self.tanks[n]["amount"] - self.cap * m["rate"] * 0.35 * dt)
            for tag in m["tags"]:
                if tag in self.tanks:
                    self.tanks[tag]["amount"] = min(self.cap, self.tanks[tag]["amount"] + self.cap * m["rate"] * dt)
        # fusion reactor
        f = self.f
        f["laser"] = min(1.0, f["laser"] + 0.035 * dt)
        firing = self.relay_on(self.laser_relay)
        if firing and f["laser"] > 0.5 and not f["ignited"]:
            f["plasma"] += 3.0e7 * dt
            f["laser"] = max(0.0, f["laser"] - 0.05 * dt)
        fuel_ok = self.level("D2") > 0.01 and self.level("T2") > 0.01 if "D2" in self.tanks else True
        if not f["ignited"] and f["plasma"] >= self.ign_temp and f["rate"] > 0 and fuel_ok:
            f["ignited"] = True
        if f["ignited"] and (f["rate"] <= 0 or not fuel_ok):
            f["ignited"] = False
        if f["ignited"]:
            target_p, target_c = 1.3e8 + f["rate"] * 2.2e6, 4.0e7 + f["rate"] * 9.0e5
            f["prod"] = f["rate"] * 1.6e5
            for tag in ("D2", "T2"):
                if tag in self.tanks:
                    self.tanks[tag]["amount"] = max(0.0, self.tanks[tag]["amount"] - f["rate"] * 18.0 * dt)
        else:
            target_p, target_c = 300.0, 300.0
            f["prod"] = 0.0
        k = 1 - math.exp(-dt / 6.0)
        if not (firing and not f["ignited"]):
            f["plasma"] += (target_p - f["plasma"]) * k
        f["case"] += (target_c - f["case"]) * k * 0.6
        load = 0.0032 + 0.0022 * math.sin(now / 47.0)       # the base uses power in waves
        f["storage"] = min(1.0, max(0.0, f["storage"] + (f["prod"] / 1.6e5) * 0.00018 * dt - load * dt))
        # time of day; the celestial manipulator turns night into morning
        self.game += self.hours_per_s * dt
        if self.game >= 24:
            self.game -= 24
            self.day += 1

    def celestial_pulse(self) -> None:
        if self.game >= 18 or self.game < 6:
            if self.game >= 18:
                self.day += 1
            self.game = 6.0


# ====================================================================== one CC computer
class Computer:
    def __init__(self, sim: "Sim", cid: int, label: str, role: str, root: Path, peripherals: dict[str, "Periph"],
                 world_key: str, rs_inputs: Callable[[str], bool]):
        self.sim, self.cid, self.label, self.role, self.root = sim, cid, label, role, root
        self.peripherals, self.world_key, self.rs_inputs = peripherals, world_key, rs_inputs
        self.inbox: queue.SimpleQueue = queue.SimpleQueue()
        self.timers: list[tuple[float, int]] = []
        self.next_timer = 1
        self.cancelled: set[int] = set()
        self.boot_t = time.time()
        self.rs_out: dict[str, bool] = {s: False for s in SIDES}
        self.open_channels: set[int] = set()
        self.sockets: dict[int, Any] = {}
        self.next_sock = 1
        self.status = "off"
        self.reboot_req = False
        self.gen = 0                                    # boot generation: events of old sockets are dropped
        self.screen: list[str] = []
        self.line = ""
        self.lua = None
        self.log: Callable[[str], None] = lambda s: sim.log(f"[{label}] {s}")

    # ------------------------------------------------------------ lifecycle
    def boot(self) -> None:
        self.close_sockets()
        self.gen += 1
        self.boot_t, self.timers, self.cancelled, self.reboot_req = time.time(), [], set(), False
        self.inbox = queue.SimpleQueue()
        self.open_channels = set()
        self.rs_out = {s: False for s in SIDES}
        lua = lua52.LuaRuntime(unpack_returned_tuples=True)
        self.lua = lua
        g = lua.globals()
        g["__py"] = lua.table_from(self._bridge())          # item access: g.__x would be name-mangled
        lua.execute((HERE / "ccenv.lua").read_text())
        self.status = g["__boot"]("startup")
        self.log(f"booted ({self.status})")

    def close_sockets(self) -> None:
        for ws in list(self.sockets.values()):
            try:
                ws.close()
            except Exception:
                pass
        self.sockets.clear()

    def post(self, *ev: Any, gen: int | None = None) -> None:
        if gen is not None and gen != self.gen:
            return                                      # from before a reboot
        self.inbox.put(ev)

    def deliver(self, ev: tuple) -> None:
        if self.status == "dead" or self.lua is None:
            return
        t = self.to_lua(list(ev))
        t["n"] = len(ev)
        self.status = self.lua.globals()["__step"](t)
        if self.status == "dead":
            self.log("program ended")
        if self.reboot_req:
            self.log("rebooting")
            self.boot()

    def run_due(self, now: float) -> None:
        while self.timers and self.timers[0][0] <= now:
            _, tid = heapq.heappop(self.timers)
            if tid in self.cancelled:
                self.cancelled.discard(tid)
                continue
            self.deliver(("timer", tid))
        for _ in range(200):
            try:
                ev = self.inbox.get_nowait()
            except queue.Empty:
                break
            self.deliver(ev)

    # ------------------------------------------------------------ value conversion
    def to_lua(self, v: Any) -> Any:
        if isinstance(v, dict):
            t = self.lua.table()
            for k, x in v.items():
                if x is not None:
                    t[k] = self.to_lua(x)
            return t
        if isinstance(v, (list, tuple)):
            t = self.lua.table()
            for i, x in enumerate(v, start=1):
                if x is not None:
                    t[i] = self.to_lua(x)
            return t
        return v

    @staticmethod
    def from_lua(v: Any, depth: int = 0) -> Any:
        if lua52.lua_type(v) == "table":
            if depth > 20:
                return None
            items = list(v.items())
            keys = [k for k, _ in items]
            if keys and all(isinstance(k, int) for k in keys) and sorted(keys) == list(range(1, len(keys) + 1)):
                return [Computer.from_lua(v[i], depth + 1) for i in range(1, len(keys) + 1)]
            return {str(k): Computer.from_lua(x, depth + 1) for k, x in items}
        return v

    def args(self, t) -> list:
        n = int(t["n"] or 0)
        return [self.from_lua(t[i]) for i in range(1, n + 1)]

    # ------------------------------------------------------------ primitives for ccenv.lua
    def _path(self, p: str) -> Path:
        full = (self.root / p).resolve()
        if not str(full).startswith(str(self.root.resolve())):
            raise PermissionError(p)
        return full

    def _bridge(self) -> dict:
        def start_timer(delay):
            tid = self.next_timer
            self.next_timer += 1
            heapq.heappush(self.timers, (time.time() + max(0.0, float(delay)), tid))
            return tid

        def fs_read(p):
            f = self._path(p)
            return f.read_bytes().decode("utf-8", "replace") if f.is_file() else None

        def fs_write(p, data):
            f = self._path(p)
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(str(data).encode("utf-8"))

        def fs_list(p):
            f = self._path(p)
            return self.to_lua(sorted(x.name for x in f.iterdir())) if f.is_dir() else self.lua.table()

        def fs_delete(p):
            f = self._path(p)
            if f.is_dir():
                shutil.rmtree(f)
            elif f.exists():
                f.unlink()

        def ws_connect_(url, headers):
            hdrs = {str(k): str(v) for k, v in (self.from_lua(headers) or {}).items()}
            threading.Thread(target=self._ws_thread, args=(str(url), hdrs, self.gen), daemon=True).start()
            return True

        def ws_send(sid, msg):
            ws = self.sockets.get(sid)
            if ws is None:
                return False
            try:
                ws.send(str(msg))
                return True
            except Exception:
                return False

        def ws_close(sid):
            ws = self.sockets.pop(sid, None)
            if ws is not None:
                try:
                    ws.close()
                except Exception:
                    pass

        def periph_names():
            return self.to_lua(list(self.peripherals))

        def periph_type(name):
            p = self.peripherals.get(name)
            return p.type if p else None

        def periph_methods(name):
            p = self.peripherals.get(name)
            return self.to_lua(p.methods() if p else [])

        def periph_call(name, method, args):
            p = self.peripherals.get(name)
            if p is None:
                raise RuntimeError(f"No such peripheral {name}")
            r = p.call(self, method, self.args(args))
            if isinstance(r, tuple):
                return tuple(self.to_lua(x) for x in r)
            return self.to_lua(r)

        def rs_set(side, on):
            self.rs_out[str(side)] = bool(on)
            self.sim.on_redstone(self)

        def json_decode(s):
            try:
                return self.to_lua(json.loads(s))
            except ValueError:
                return None

        def term_write(s):
            self.line += str(s)

        def term_newline():
            if self.line:
                self.screen.append(self.line)
                self.screen = self.screen[-40:]
            self.line = ""

        def term_clear():
            self.screen = []
            self.line = ""

        return {
            "clock": lambda: round(time.time() - self.boot_t, 2),
            "epoch": lambda kind=None: int(time.time() * 1000) if kind == "utc" else int(self.sim.world.game * 3600 * 1000 / 72),
            "game_time": lambda: self.sim.world.game,
            "game_day": lambda: self.sim.world.day,
            "computer_id": lambda: self.cid,
            "computer_label": lambda: self.label,
            "set_label": lambda lbl: setattr(self, "label", lbl),
            "start_timer": start_timer,
            "cancel_timer": lambda tid: self.cancelled.add(tid),
            "queue_event": lambda t: self.post(*self.args(t)),
            "reboot": lambda: setattr(self, "reboot_req", True),
            "shutdown": lambda: setattr(self, "status", "dead"),
            "log": lambda s: self.log(str(s)),
            "term_write": term_write, "term_newline": term_newline, "term_clear": term_clear,
            "fs_exists": lambda p: self._path(p).exists(),
            "fs_isdir": lambda p: self._path(p).is_dir(),
            "fs_list": fs_list, "fs_read": fs_read, "fs_write": fs_write,
            "fs_mkdir": lambda p: self._path(p).mkdir(parents=True, exist_ok=True),
            "fs_delete": fs_delete,
            "ws_connect": ws_connect_, "ws_send": ws_send, "ws_close": ws_close,
            "periph_names": periph_names, "periph_type": periph_type, "periph_methods": periph_methods,
            "periph_call": periph_call,
            "rs_get": lambda side: bool(self.rs_inputs(str(side))),
            "rs_set": rs_set, "rs_out": lambda side: self.rs_out.get(str(side), False),
            "json_decode": json_decode,
        }

    def _ws_thread(self, url: str, headers: dict, gen: int) -> None:
        try:
            ws = ws_connect(url, additional_headers=headers, open_timeout=10, max_size=2 ** 20)
        except Exception as e:
            self.post("websocket_failure", url, str(e), gen=gen)
            return
        if gen != self.gen:
            ws.close()
            return
        sid = self.next_sock
        self.next_sock += 1
        self.sockets[sid] = ws
        self.post("websocket_success", url, {"__ws": sid}, gen=gen)
        try:
            for msg in ws:
                self.post("websocket_message", url, msg if isinstance(msg, str) else msg.decode("utf-8", "replace"),
                          False, gen=gen)
        except ConnectionClosed:
            pass
        code, reason = getattr(ws, "close_code", None), getattr(ws, "close_reason", None) or None
        self.sockets.pop(sid, None)
        self.post("websocket_closed", url, reason, code, gen=gen)


# ====================================================================== peripherals
class Periph:
    type = "?"

    def methods(self) -> list[str]:
        return [m[3:] for m in dir(self) if m.startswith("lu_")]

    def call(self, comp: Computer, method: str, args: list) -> Any:
        fn = getattr(self, "lu_" + method, None)
        if fn is None:
            raise RuntimeError(f"No such method {method}")
        return fn(comp, *args)


class EnderModem(Periph):
    type = "modem"

    def lu_isWireless(self, comp):
        return True

    def lu_open(self, comp, ch):
        comp.open_channels.add(int(ch))

    def lu_close(self, comp, ch):
        comp.open_channels.discard(int(ch))

    def lu_isOpen(self, comp, ch):
        return int(ch) in comp.open_channels

    def lu_transmit(self, comp, ch, reply, msg):
        comp.sim.transmit(comp, int(ch), int(reply), msg)


class Relay(Periph):
    type = "redstone_relay"

    def __init__(self, world: World, key: str):
        self.world, self.key = world, key
        world.relays.setdefault(key, {s: False for s in SIDES})

    def lu_setOutput(self, comp, side, on):
        if side not in SIDES:
            raise RuntimeError(f"Invalid side ({side})")
        self.world.relays[self.key][side] = bool(on)

    def lu_getOutput(self, comp, side):
        return self.world.relays[self.key].get(side, False)

    def lu_getInput(self, comp, side):
        return False


class FusionAdapter(Periph):
    type = "fusionReactorLogicAdapter"

    def __init__(self, world: World):
        self.w = world

    def lu_isIgnited(self, comp):
        return self.w.f["ignited"]

    def lu_getPlasmaTemperature(self, comp):
        return self.w.f["plasma"]

    def lu_getCaseTemperature(self, comp):
        return self.w.f["case"]

    def lu_getInjectionRate(self, comp):
        return self.w.f["rate"]

    def lu_setInjectionRate(self, comp, rate):
        r = int(rate)
        if r < 0 or r > 98 or r % 2:
            raise RuntimeError("Injection rate must be an even number from 0 to 98")
        self.w.f["rate"] = r

    def lu_getMinInjectionRate(self, comp, active=True):
        return 2

    def lu_getMaxPlasmaTemperature(self, comp, active=True):
        return 1.3e8 + self.w.f["rate"] * 2.2e6

    def lu_getMaxCasingTemperature(self, comp, active=True):
        return 4.0e7 + self.w.f["rate"] * 9.0e5

    def lu_getIgnitionTemperature(self, comp, active=True):
        return self.w.ign_temp

    def lu_getProductionRate(self, comp):
        return self.w.f["prod"]


class Level(Periph):
    def __init__(self, typ: str, getter: Callable[[], float]):
        self.type, self.getter = typ, getter

    def lu_getEnergyFilledPercentage(self, comp):
        return self.getter()


class Speaker(Periph):
    type = "speaker"

    def lu_playNote(self, comp, instrument, volume=1, pitch=12):
        comp.log(f"speaker: {instrument} {pitch}")
        return True


class AE2:
    """The ME system the item farm PLC sees: stock drains (the chem plant eats it), essence grows while the
    item's harvester runs (or always, without a harvester), crafting jobs turn essence into items over time."""

    def __init__(self, farm_cfg: dict, world: World, seed: int = 11):
        rnd = random.Random(seed)
        self.world = world
        self.items: dict[str, dict] = {}
        self.jobs: list[dict] = []
        for it in farm_cfg["items"]:
            farm = it.get("farm") or None
            self.items[it["item"]] = {"tag": it["tag"], "stock": float(rnd.randint(20, int(it["target"]))),
                                      "drain": rnd.uniform(0.6, 1.6), "grow": rnd.uniform(1.5, 3.0),
                                      "relay": farm and farm.get("relay"), "essence": it.get("essence")}
            if it.get("essence"):
                self.items[it["essence"]] = {"tag": it["tag"] + "~", "stock": float(rnd.randint(200, 900)),
                                             "drain": 0.0, "grow": 0.0}
        self.t = time.time()

    def step(self) -> None:
        now = time.time()
        dt = min(now - self.t, 1.0)
        self.t = now
        for name, x in list(self.items.items()):
            if x.get("essence") is None and x["tag"].endswith("~"):
                continue
            x["stock"] = max(0.0, x["stock"] - x["drain"] * dt)
            ess = self.items.get(x.get("essence") or "")
            if ess is not None:
                farming = self.world.relay_on(x["relay"] + "@farm") if x.get("relay") else True
                if farming:
                    ess["stock"] += x["grow"] * dt
        for j in self.jobs:
            j["left"] -= dt
        for j in [j for j in self.jobs if j["left"] <= 0]:
            self.jobs.remove(j)
            self.items[j["item"]]["stock"] += j["count"]

    def crafting(self, item: str) -> bool:
        return any(j["item"] == item for j in self.jobs)

    def craft(self, item: str, count: int) -> tuple[bool, str]:
        x = self.items.get(item)
        if x is None or not x.get("essence"):
            return False, "NOT_CRAFTABLE"
        ess = self.items[x["essence"]]
        if ess["stock"] < count:
            return False, "MISSING_ITEMS"
        ess["stock"] -= count
        self.jobs.append({"item": item, "count": count, "left": 2.0 + count / 32.0})
        return True, "CRAFTING_STARTED"


class MEBridge(Periph):
    type = "me_bridge"

    def __init__(self, ae: AE2):
        self.ae = ae

    def lu_isOnline(self, comp):
        return True

    def lu_getItem(self, comp, f, *_):
        x = self.ae.items.get((f or {}).get("name"))
        if x is None:
            return None, "NOT_FOUND"
        n = int(x["stock"])
        return {"name": f["name"], "count": n, "displayName": f["name"], "isCraftable": bool(x.get("essence"))}

    def lu_isItemCrafting(self, comp, f, *_):
        return self.ae.crafting((f or {}).get("name"))

    def lu_isItemCraftable(self, comp, f, *_):
        x = self.ae.items.get((f or {}).get("name"))
        return bool(x and x.get("essence"))

    def lu_craftItem(self, comp, f, *_):
        f = f or {}
        return self.ae.craft(f.get("name"), int(f.get("count") or 1))

    def lu_listItems(self, comp):
        return [{"name": k, "count": int(x["stock"]), "displayName": k, "isCraftable": bool(x.get("essence"))}
                for k, x in self.ae.items.items()]


# ====================================================================== the simulation
class Sim:
    def __init__(self, args):
        self.args = args
        self.quiet = args.quiet
        self.state_dir = Path(args.state_dir)
        if args.fresh and self.state_dir.exists():
            shutil.rmtree(self.state_dir)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.manifest = load_manifest_tool()
        chem_cfg = self.read_lua_table(ROOT / "computers" / "chem-plc" / "config.lua")
        self.world = World(chem_cfg, day_minutes=args.day_minutes)
        farm_cfg = self.read_lua_table(ROOT / "computers" / "item-farm" / "config.lua")
        self.farm_cfg = farm_cfg
        self.ae = AE2(farm_cfg, self.world)
        self.computers: list[Computer] = []
        self.tx_seq = 0
        self.last_tx = 0.0
        self.running = True

    def log(self, s: str) -> None:
        if not self.quiet:
            print(time.strftime("%H:%M:%S"), s, flush=True)

    def read_lua_table(self, path: Path) -> dict:
        lua = lua52.LuaRuntime()
        return Computer.from_lua(lua.execute(path.read_text()))

    def install(self, role: str, cid: int) -> Path:
        root = self.state_dir / f"computer_{cid}"
        fresh = not root.exists()
        root.mkdir(parents=True, exist_ok=True)
        for src, dst, is_cfg in self.manifest.files_for(role):
            target = root / dst
            if is_cfg and target.exists():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / src, target)
        (root / ".atm10-plc.db").write_text(
            '{ role = "%s", ref = "main", sha = "%s", installed = %d }' % (role, self.args.sha, int(time.time() * 1000)))
        if fresh or self.args.key:
            web = '{ url = "%s", token = "%s", enabled = true }' % (self.args.url, self.args.key or self.args.token)
            existing = root / "web.db"
            if existing.exists() and not self.args.fresh:
                text = existing.read_text()
                # keep an adopted token; update url/key
                lua = lua52.LuaRuntime()
                saved = Computer.from_lua(lua.execute("return " + text)) or {}
                saved.update({"url": self.args.url, "token": self.args.key or self.args.token, "enabled": True})
                web = "{ " + ", ".join(f'{k} = {json.dumps(v)}' for k, v in saved.items() if v is not None) + " }"
            (root / "web.db").write_text(web)
        return root

    def add(self, role: str, cid: int, label: str, peripherals: dict[str, Periph], key: str) -> Computer:
        root = self.install(role, cid)
        world = self.world
        comp = Computer(self, cid, label, role, root, peripherals, key,
                        lambda side, k=key: world.estop[k] if (k == "chem" and side == "left") or
                        (k == "fusion" and side == "right") else False)
        self.computers.append(comp)
        return comp

    def build(self) -> None:
        w = self.world
        roles = set(self.args.roles.split(","))
        if "chem-plc" in roles:
            periph = {"top": EnderModem()}
            for m in w.machines:
                for r in m["relays"]:
                    if r:
                        periph[r] = Relay(w, f"{r}@chem")
            self.add("chem-plc", 12, "CHEM_PLC", periph, "chem")
        if "fusion-plc" in roles:
            self.add("fusion-plc", 14, "FUSION_PLC", {
                "top": EnderModem(), "fusionReactorLogicAdapter_1": FusionAdapter(w),
                "inductionPort_1": Level("inductionPort", lambda: w.f["storage"]),
                "laserAmplifier_1": Level("laserAmplifier", lambda: w.f["laser"]),
                "redstone_relay_7": Relay(w, "redstone_relay_7@fusion"), "speaker_0": Speaker()}, "fusion")
        if "celestial" in roles:
            self.add("celestial", 17, "CELESTIAL", {"top": EnderModem()}, "celestial")
        if "item-farm" in roles:
            periph: dict[str, Periph] = {"top": EnderModem(), "me_bridge_0": MEBridge(self.ae)}
            for it in self.farm_cfg["items"]:
                r = (it.get("farm") or {}).get("relay")
                if r:
                    periph[r] = Relay(w, f"{r}@farm")
            self.add("item-farm", 19, "ITEM_FARM", periph, "farm")

    def on_redstone(self, comp: Computer) -> None:
        if comp.role == "celestial":
            on = any(comp.rs_out.values())
            if on and not self.world.celestial_out:
                self.world.celestial_pulse()
                self.log("[world] the Celestial Manipulator turned night into morning")
            self.world.celestial_out = on

    def transmit(self, sender: Computer | None, ch: int, reply: int, msg: Any) -> None:
        payload = Computer.from_lua(msg) if sender is not None else msg
        for c in self.computers:
            if c is not sender and ch in c.open_channels:
                c.post("modem_message", "top", ch, reply, payload, 16)

    def tank_transmitters(self) -> None:
        self.tx_seq += 1
        for tag, t in self.world.tanks.items():
            if not t["ok"]:
                continue
            self.transmit(None, 4200, 4200, {"proto": "tankplc", "v": 1, "tag": tag, "seq": self.tx_seq, "ok": True,
                                             "level": t["amount"] / self.world.cap, "amount": t["amount"],
                                             "cap": self.world.cap, "chem": t["chem"]})

    def run(self, seconds: float | None = None) -> None:
        self.build()
        for c in self.computers:
            c.boot()
        end = time.time() + seconds if seconds else None
        last_dump = time.time()
        while self.running and (end is None or time.time() < end):
            now = time.time()
            self.world.step()
            self.ae.step()
            if now - self.last_tx >= 1.0:
                self.last_tx = now
                self.tank_transmitters()
            for c in self.computers:
                c.run_due(now)
            if self.args.screens and now - last_dump > self.args.screens:
                last_dump = now
                for c in self.computers:
                    print(f"----- {c.label} -----\n" + "\n".join(c.screen[-12:]), flush=True)
            time.sleep(0.01)
        for c in self.computers:
            c.close_sockets()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="ws://127.0.0.1:8080/ws/plc", help="webapp device socket")
    ap.add_argument("--key", default="", help="join key (atj_...) or device token for every computer")
    ap.add_argument("--token", default="", help="alias for --key")
    ap.add_argument("--roles", default="chem-plc,fusion-plc,celestial,item-farm")
    ap.add_argument("--state-dir", default=str(ROOT / ".ccsim"))
    ap.add_argument("--fresh", action="store_true", help="wipe the computers' files first")
    ap.add_argument("--seconds", type=float, default=None, help="stop after this long")
    ap.add_argument("--day-minutes", type=float, default=8.0, help="real minutes per game day")
    ap.add_argument("--sha", default="0" * 40, help="commit to report as installed")
    ap.add_argument("--screens", type=float, default=0, help="print the computers' screens every N seconds")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()
    if not (args.key or args.token):
        ap.error("--key is required (the join key from the webapp's Devices page, or a device token)")
    sim = Sim(args)
    try:
        sim.run(args.seconds)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

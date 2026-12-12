"""Device schemas: cleaning what a computer sends, the built-in schema for protocol v1 chem PLCs,
and checking commands against a schema before they go out."""
from __future__ import annotations

import re
from typing import Any

from .security import role_at_least
from .util import as_list, get_path, is_number

SEVERITIES = ("info", "warning", "critical")
SEV_RANK = {s: i for i, s in enumerate(SEVERITIES)}
ALARM_OPS = ("truthy", "falsy", "eq", "ne", "lt", "le", "gt", "ge", "in")
ARG_TYPES = ("int", "num", "enum", "bool", "str")
RESERVED_ARGS = {"type", "id", "cmd", "user", "args"}
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
_PATH = re.compile(r"^[A-Za-z0-9_.:-]{0,128}$")


class CommandError(Exception):
    pass


def _s(x: Any, n: int = 200) -> str | None:
    if x is None:
        return None
    if isinstance(x, (str, int, float, bool)):
        return str(x)[:n]
    return None


def _num(x: Any) -> float | None:
    return float(x) if is_number(x) else None


def _clean_json(x: Any, depth: int = 0) -> Any:
    """Bounded copy of arbitrary JSON (widgets): limits depth, list and string sizes."""
    if depth > 6:
        return None
    if isinstance(x, dict):
        return {str(k)[:64]: _clean_json(v, depth + 1) for k, v in list(x.items())[:64]}
    if isinstance(x, list):
        return [_clean_json(v, depth + 1) for v in x[:64]]
    if isinstance(x, str):
        return x[:300]
    if isinstance(x, (int, float, bool)) or x is None:
        return x
    return None


def normalize_schema(raw: Any) -> dict:
    s = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {
        "title": _s(s.get("title"), 80),
        "view": _s(s.get("view"), 40),
        "icon": _s(s.get("icon"), 24),
        "fuel_tags": [t for t in (_s(v, 16) for v in as_list(s.get("fuel_tags"))) if t][:8],
        "metrics": {},
        "commands": [],
        "alarms": [],
        "widgets": [],
    }
    metrics = s.get("metrics") if isinstance(s.get("metrics"), dict) else {}
    for key, m in list(metrics.items())[:256]:
        if not isinstance(m, dict) or not _PATH.match(str(key)):
            continue
        out["metrics"][str(key)] = {k: v for k, v in {
            "label": _s(m.get("label"), 80), "unit": _s(m.get("unit"), 12), "scale": _num(m.get("scale")),
            "digits": _num(m.get("digits")), "min": _num(m.get("min")), "max": _num(m.get("max")),
            "kind": _s(m.get("kind"), 12), "group": _s(m.get("group"), 40), "tag": _s(m.get("tag"), 16),
        }.items() if v is not None}

    seen = set()
    for c in as_list(s.get("commands"))[:64]:
        if not isinstance(c, dict) or not _ID.match(str(c.get("id", ""))) or c["id"] in seen:
            continue
        seen.add(c["id"])
        role = c.get("role") if c.get("role") in ("operator", "admin") else "operator"
        args = {}
        raw_args = c.get("args") if isinstance(c.get("args"), dict) else {}
        for name, a in list(raw_args.items())[:16]:
            if not isinstance(a, dict) or a.get("t") not in ARG_TYPES or name in RESERVED_ARGS or not _ID.match(name):
                continue
            spec: dict[str, Any] = {"t": a["t"]}
            for k in ("min", "max", "step"):
                if _num(a.get(k)) is not None:
                    spec[k] = _num(a.get(k))
            if a["t"] == "enum":
                spec["values"] = [v for v in as_list(a.get("values")) if isinstance(v, (str, int, float))][:32]
            if a["t"] == "str":
                spec["max_len"] = int(min(_num(a.get("max_len")) or 64, 256))
            if a.get("opt") is True:
                spec["opt"] = True
            if "default" in a and isinstance(a["default"], (str, int, float, bool)):
                spec["default"] = a["default"]
            args[name] = spec
        out["commands"].append({k: v for k, v in {
            "id": c["id"], "label": _s(c.get("label"), 60) or c["id"], "role": role,
            "danger": c.get("danger") is True, "confirm": _s(c.get("confirm"), 300),
            "confirm_when": _clean_json(c.get("confirm_when")) if isinstance(c.get("confirm_when"), dict) else None,
            "group": _s(c.get("group"), 24), "hint": _s(c.get("hint"), 200), "args": args,
        }.items() if v is not None})

    seen = set()
    for a in as_list(s.get("alarms"))[:128]:
        if not isinstance(a, dict) or not _ID.match(str(a.get("id", ""))) or a["id"] in seen:
            continue
        if a.get("op") not in ALARM_OPS or not _PATH.match(str(a.get("path", ""))):
            continue
        seen.add(a["id"])
        value = a.get("value")
        if a["op"] == "in":
            value = [v for v in as_list(value) if isinstance(v, (str, int, float, bool))][:32]
        elif not isinstance(value, (str, int, float, bool)) and value is not None:
            continue
        out["alarms"].append({k: v for k, v in {
            "id": a["id"], "path": str(a.get("path", "")), "op": a["op"], "value": value,
            "each": _s(a.get("each"), 64), "key": _s(a.get("key"), 64),
            "hyst": _num(a.get("hyst")) or 0.0, "delay": max(0.0, min(_num(a.get("delay")) or 0.0, 3600.0)),
            "sev": a.get("sev") if a.get("sev") in SEVERITIES else "warning",
            "text": _s(a.get("text"), 200) or a["id"],
        }.items() if v is not None})

    out["widgets"] = [w for w in (_clean_json(w) for w in as_list(s.get("widgets"))[:48]) if isinstance(w, dict)]
    return out


# ---------------------------------------------------------------- protocol v1 (classic chem PLC)
def _slug(x: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(x).lower()).strip("_") or "x"


def legacy_chem_schema(state: dict) -> dict:
    """What computers/chem-plc/webschema.lua would send, rebuilt from a v1 state message."""
    tanks = [t for t in as_list(state.get("tanks")) if isinstance(t, dict)]
    machines = [m for m in as_list(state.get("machines")) if isinstance(m, dict)]
    metrics = {f"tank.{t.get('tag')}": {"label": t.get("name") or t.get("tag"), "unit": "%", "scale": 100, "min": 0,
                                       "max": 1, "group": "Tank levels", "tag": t.get("tag")} for t in tanks}
    for m in machines:
        metrics[f"run.{_slug(m.get('name', ''))}"] = {"label": m.get("name"), "kind": "bool", "group": "Machines running"}
    metrics["plc.scan_ms"] = {"label": "Scan time", "unit": "ms", "digits": 2, "group": "PLC"}
    n = max(1, len(machines))
    return normalize_schema({
        "title": "Chemical plant", "view": "chem-plc", "icon": "flask", "metrics": metrics,
        "commands": [
            {"id": "set_mode", "label": "Machine mode", "role": "operator",
             "args": {"machine": {"t": "int", "min": 1, "max": n},
                      "mode": {"t": "enum", "values": ["AUTO", "OFF", "HAND"]}},
             "confirm_when": {"mode": "HAND"},
             "confirm": "HAND runs the machine regardless of tank level. It still stops at the overflow limit."},
            {"id": "reset", "label": "Reset fault", "role": "operator"},
            {"id": "all_off", "label": "All machines off", "role": "operator", "danger": True,
             "confirm": "Switch every machine to OFF?"},
        ],
        "alarms": [
            {"id": "estop", "path": "plc.estop_ok", "op": "falsy", "sev": "critical", "text": "E-stop pressed"},
            {"id": "fault", "path": "plc.fault", "op": "truthy", "sev": "critical",
             "text": "PLC fault latched: {plc.fault_text}"},
            {"id": "signal", "each": "tanks", "key": "tag", "path": "status", "op": "in",
             "value": ["LOST", "FAULT", "NONE"], "delay": 10, "sev": "warning",
             "text": "{name}: no valid level signal ({status})"},
            {"id": "low", "each": "tanks", "key": "tag", "path": "level", "op": "lt", "value": 0.10, "hyst": 0.02,
             "delay": 30, "sev": "warning", "text": "{name} below 10 %"},
            {"id": "high", "each": "tanks", "key": "tag", "path": "level", "op": "gt", "value": 0.99, "hyst": 0.01,
             "delay": 30, "sev": "warning", "text": "{name} is almost full"},
            {"id": "blocked", "each": "machines", "key": "name", "path": "state", "op": "eq", "value": "BLOCKED",
             "delay": 120, "sev": "info", "text": "{name} blocked: {why}"},
        ],
    })


def legacy_metrics(state: dict) -> dict[str, float]:
    out: dict[str, float] = {}
    for t in as_list(state.get("tanks")):
        if isinstance(t, dict) and t.get("status") == "OK" and is_number(t.get("level")):
            out[f"tank.{t.get('tag')}"] = float(t["level"])
    for m in as_list(state.get("machines")):
        if isinstance(m, dict):
            out[f"run.{_slug(m.get('name', ''))}"] = 1.0 if m.get("out") else 0.0
    scan = get_path(state, "plc.scan_ms")
    if is_number(scan):
        out["plc.scan_ms"] = float(scan)
    return out


# ---------------------------------------------------------------- command checks
def find_command(schema: dict | None, cmd: str) -> dict | None:
    for c in (schema or {}).get("commands", []):
        if c.get("id") == cmd:
            return c
    return None


def validate_command(schema: dict | None, cmd: Any, args: Any, user_role: str,
                     update_refs: list[str]) -> tuple[dict, dict]:
    if not isinstance(cmd, str) or not _ID.match(cmd):
        raise CommandError("That is not a valid command.")
    spec = find_command(schema, cmd)
    if spec is None:
        raise CommandError(f"This device has no '{cmd}' command.")
    needed = spec.get("role", "operator")
    if not role_at_least(user_role, needed):
        raise CommandError(f"Your account needs the {needed} role for this.")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise CommandError("Command arguments must be an object.")
    specs: dict = spec.get("args", {})
    for k in args:
        if k not in specs:
            raise CommandError(f"Unknown argument '{k}'.")
    out: dict[str, Any] = {}
    for name, a in specs.items():
        if name not in args or args[name] is None:
            if "default" in a:
                out[name] = a["default"]
                continue
            if a.get("t") == "enum" and a.get("values") and cmd == "sys.update":
                out[name] = a["values"][0]
                continue
            if a.get("opt"):
                continue
            raise CommandError(f"Missing argument '{name}'.")
        v, t = args[name], a.get("t")
        if t in ("int", "num"):
            if not is_number(v):
                raise CommandError(f"'{name}' must be a number.")
            if t == "int":
                if float(v) != int(v):
                    raise CommandError(f"'{name}' must be a whole number.")
                v = int(v)
            if "min" in a and v < a["min"]:
                raise CommandError(f"'{name}' must be at least {a['min']:g}.")
            if "max" in a and v > a["max"]:
                raise CommandError(f"'{name}' must be at most {a['max']:g}.")
            if a.get("step"):
                steps = (v - a.get("min", 0)) / a["step"]
                if abs(round(steps) - steps) > 1e-6:
                    raise CommandError(f"'{name}' must be in steps of {a['step']:g}.")
        elif t == "enum":
            if v not in a.get("values", []):
                raise CommandError(f"'{name}' must be one of {', '.join(map(str, a.get('values', [])))}.")
        elif t == "bool":
            if not isinstance(v, bool):
                raise CommandError(f"'{name}' must be true or false.")
        elif t == "str":
            if not isinstance(v, str) or len(v) > a.get("max_len", 64):
                raise CommandError(f"'{name}' must be text of at most {a.get('max_len', 64)} characters.")
        out[name] = v
    if cmd == "sys.update" and out.get("ref") not in update_refs:
        raise CommandError("That ref is not in UPDATE_REFS on the server.")
    return spec, out

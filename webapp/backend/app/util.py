"""Small shared helpers: paths into device state, text templates, CC JSON quirks."""
from __future__ import annotations

import math
import re
import time
from typing import Any

_MISSING = object()


def now() -> float:
    return time.time()


def as_list(x: Any) -> list:
    """CC's serializeJSON writes an empty Lua table as {} - treat that as an empty list."""
    if isinstance(x, list):
        return x
    if isinstance(x, dict) and not x:
        return []
    return []


def get_path(obj: Any, path: str, default: Any = None) -> Any:
    """'links.CHEM.lost' / 'tanks.0.level' into nested dicts/lists."""
    cur = obj
    if not path:
        return cur
    for part in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part, _MISSING)
        elif isinstance(cur, list):
            try:
                cur = cur[int(part)]
            except (ValueError, IndexError):
                cur = _MISSING
        else:
            cur = _MISSING
        if cur is _MISSING:
            return default
    return cur


def is_number(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def fmt_value(v: Any, filt: str | None = None) -> str:
    if v is None:
        return "?"
    if filt == "pct" and is_number(v):
        return f"{v * 100:.1f} %"
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, float):
        if abs(v) >= 1000:
            return f"{v:,.0f}"
        return f"{v:.3g}"
    return str(v)


_TPL = re.compile(r"\{([A-Za-z0-9_.]+)(?:\|([a-z]+))?\}")


def render(template: str, ctx: Any, root: Any = None) -> str:
    """'{name} below 10 %' with values from ctx (falls back to root)."""
    def sub(m: re.Match) -> str:
        v = get_path(ctx, m.group(1), _MISSING)
        if v is _MISSING and root is not None:
            v = get_path(root, m.group(1), _MISSING)
        return fmt_value(None if v is _MISSING else v, m.group(2))
    return _TPL.sub(sub, str(template))[:300]


_CLOCK = re.compile(r"^\s*(?:\d+(?:\.\d+)?|\d{1,2}:\d{2}(?:\s?[AP]M)?)\s{2,}")


def strip_clock(line: str) -> str:
    """'  123.4  Separator water: START' -> 'Separator water: START' (os.clock or game-time prefix of PLC logs)."""
    return _CLOCK.sub("", line, count=1).strip()


def clamp_str(s: Any, n: int) -> str:
    return str(s if s is not None else "")[:n]

#!/usr/bin/env python3
"""Syntax-check every .lua file with Lua 5.2 (close to CC:Tweaked's Cobalt). Needs: pip install lupa"""
import sys
from pathlib import Path

import lupa.lua52 as lua

ROOT = Path(__file__).resolve().parents[1]
SKIP = {"node_modules", ".git", ".ccsim"}
check = lua.LuaRuntime().eval("function(src, name) local _, err = load(src, '=' .. name) return err end")
files = [p for p in sorted(ROOT.rglob("*.lua")) if not SKIP & set(p.relative_to(ROOT).parts)]
bad = [err for p in files if (err := check(p.read_text(encoding="utf-8", errors="replace"), str(p.relative_to(ROOT))))]
for err in bad:
    print(err)
print(f"{len(files)} Lua files, {len(bad)} with syntax errors")
sys.exit(1 if bad else 0)

"""REST API. Every route needs a session; roles: viewer < operator < admin."""
from __future__ import annotations

import csv
import io
import os
import platform
import sqlite3
import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import PROTOCOL, __version__
from .auth import COOKIE, current, need, public_user
from .schema import ALARM_OPS, SEVERITIES, CommandError
from .security import ROLES, dummy_verify, password_problem, role_at_least, verify_password, hash_password

router = APIRouter(prefix="/api")
Role = Literal["viewer", "operator", "admin"]
Sev = Literal["info", "warning", "critical"]


def ctx(request: Request):
    return request.app.state.ctx


def ip_of(request: Request) -> str | None:
    return request.client.host if request.client else None


def base_url(request: Request) -> str:
    """PUBLIC_URL, or what the browser used. The scheme comes from uvicorn, which only believes
    X-Forwarded-Proto from FORWARDED_ALLOW_IPS (the reverse proxy)."""
    s = ctx(request).settings
    return s.public_url or f"{request.url.scheme}://{request.headers.get('host', request.url.netloc)}"


def ws_url(request: Request) -> str:
    return base_url(request).replace("https://", "wss://", 1).replace("http://", "ws://", 1) + "/ws/plc"


# ---------------------------------------------------------------- auth
class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)
    remember: bool = False


@router.post("/auth/login")
async def login(body: LoginIn, request: Request, response: Response):
    c = ctx(request)
    ip = ip_of(request) or "?"
    if c.throttle.blocked(ip, body.username):
        raise HTTPException(429, "Too many failed attempts. Wait a few minutes.")
    user = await c.db.fetchone("SELECT * FROM users WHERE username = ?", (body.username.strip(),))
    if user is None:
        await dummy_verify(body.password, c.settings.scrypt_n)
        ok = False
    else:
        ok = await verify_password(body.password, user["pw_hash"]) and not user["disabled"]
    if not ok:
        c.throttle.fail(ip, body.username)
        await c.journal.audit("login", "login failed", ip=ip, detail={"username": body.username[:64]}, ok=False)
        raise HTTPException(401, "Wrong username or password.")
    c.throttle.success(ip, body.username)
    token, idle = await c.auth.new_session(user["id"], ip, request.headers.get("user-agent"), body.remember)
    await c.db.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (time.time(), user["id"]))
    secure = base_url(request).startswith("https://")
    response.set_cookie(COOKIE, token, max_age=int(idle) if body.remember else None, httponly=True,
                        samesite="strict", secure=secure, path="/")
    await c.journal.audit("login", "logged in", user=user, ip=ip, ok=True)
    c.notifier.base_url = base_url(request)
    return {"user": public_user(user)}


@router.post("/auth/logout")
async def logout(request: Request, response: Response):
    c = ctx(request)
    sid = await c.auth.end_session(request.cookies.get(COOKIE))
    if sid:
        c.hub.kick_session(session_id=sid)
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
async def me(request: Request, user: dict = Depends(current)):
    c = ctx(request)
    return {"user": public_user(user), "server": {
        "version": __version__, "protocol": PROTOCOL, "ws_url": ws_url(request),
        "update_refs": c.settings.update_refs, "repo": c.settings.github_repo,
        "push_key": c.notifier.public_key if c.notifier.cfg.get("push_enabled") else None,
        "offline_s": c.settings.offline_s, "time": time.time()}}


class PrefsIn(BaseModel):
    prefs: dict[str, Any]


@router.put("/me/prefs")
async def set_prefs(body: PrefsIn, request: Request, user: dict = Depends(current)):
    import json
    raw = json.dumps(body.prefs)
    if len(raw) > 4000:
        raise HTTPException(400, "Preferences are too large.")
    await ctx(request).db.execute("UPDATE users SET prefs = ? WHERE id = ?", (raw, user["id"]))
    return {"ok": True}


class PasswordIn(BaseModel):
    current: str = Field(max_length=256)
    new: str = Field(max_length=256)


@router.post("/me/password")
async def change_password(body: PasswordIn, request: Request, user: dict = Depends(current)):
    c = ctx(request)
    if not await verify_password(body.current, user["pw_hash"]):
        raise HTTPException(400, "The current password is wrong.")
    problem = password_problem(body.new)
    if problem:
        raise HTTPException(400, problem)
    h = await hash_password(body.new, c.settings.scrypt_n)
    await c.db.execute("UPDATE users SET pw_hash = ?, pw_changed_at = ? WHERE id = ?", (h, time.time(), user["id"]))
    await c.auth.end_user_sessions(user["id"], keep=request.state.session["id"])
    await c.journal.audit("user", "changed own password", user=user, ip=ip_of(request), ok=True)
    return {"ok": True}


@router.get("/me/sessions")
async def my_sessions(request: Request, user: dict = Depends(current)):
    rows = await ctx(request).db.fetchall(
        "SELECT id, created_at, last_seen_at, expires_at, ip, ua FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC",
        (user["id"],))
    mine = request.state.session["id"]
    return [{"id": r["id"][:12], "current": r["id"] == mine, **{k: r[k] for k in r if k != "id"}} for r in rows]


@router.delete("/me/sessions/{sid}")
async def end_my_session(sid: str, request: Request, user: dict = Depends(current)):
    c = ctx(request)
    rows = await c.db.fetchall("SELECT id FROM sessions WHERE user_id = ? AND id LIKE ?", (user["id"], sid[:12] + "%"))
    for r in rows:
        await c.db.execute("DELETE FROM sessions WHERE id = ?", (r["id"],))
        c.hub.kick_session(session_id=r["id"])
    return {"ok": True, "ended": len(rows)}


# ---------------------------------------------------------------- users (admin)
class UserIn(BaseModel):
    username: str = Field(min_length=2, max_length=32, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(max_length=256)
    role: Role
    display: str = Field(default="", max_length=60)


class UserPatch(BaseModel):
    role: Role | None = None
    disabled: bool | None = None
    display: str | None = Field(default=None, max_length=60)
    password: str | None = Field(default=None, max_length=256)


@router.get("/users")
async def users(request: Request, _: dict = Depends(need("admin"))):
    return [public_user(u) for u in await ctx(request).db.fetchall("SELECT * FROM users ORDER BY username")]


@router.post("/users")
async def add_user(body: UserIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    problem = password_problem(body.password)
    if problem:
        raise HTTPException(400, problem)
    try:
        u = await c.auth.create_user(body.username, body.password, body.role, body.display)
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That username is taken.")
    await c.journal.audit("user", f"added user {u['username']} ({u['role']})", user=admin, ip=ip_of(request), ok=True)
    return public_user(u)


@router.patch("/users/{uid}")
async def edit_user(uid: int, body: UserPatch, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    u = await c.db.fetchone("SELECT * FROM users WHERE id = ?", (uid,))
    if not u:
        raise HTTPException(404, "No such user.")
    losing_admin = u["role"] == "admin" and not u["disabled"] and (
        (body.role is not None and body.role != "admin") or body.disabled is True)
    if losing_admin and await c.auth.admins() <= 1:
        raise HTTPException(400, "Keep at least one active admin.")
    changes: dict[str, Any] = {}
    if body.role is not None:
        changes["role"] = body.role
    if body.disabled is not None:
        changes["disabled"] = int(body.disabled)
    if body.display is not None:
        changes["display"] = body.display
    if body.password:
        problem = password_problem(body.password)
        if problem:
            raise HTTPException(400, problem)
        changes["pw_hash"] = await hash_password(body.password, c.settings.scrypt_n)
        changes["pw_changed_at"] = time.time()
    if changes:
        await c.db.execute(f"UPDATE users SET {', '.join(f'{k} = ?' for k in changes)} WHERE id = ?",
                           [*changes.values(), uid])
    if body.disabled or body.password or (body.role and body.role != u["role"]):
        await c.auth.end_user_sessions(uid)
        c.hub.kick_session(user_id=uid)
    what = ", ".join(k if k != "pw_hash" else "password" for k in changes if k != "pw_changed_at")
    await c.journal.audit("user", f"changed user {u['username']}: {what}", user=admin, ip=ip_of(request), ok=True)
    return public_user(await c.db.fetchone("SELECT * FROM users WHERE id = ?", (uid,)))


@router.delete("/users/{uid}")
async def delete_user(uid: int, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    u = await c.db.fetchone("SELECT * FROM users WHERE id = ?", (uid,))
    if not u:
        raise HTTPException(404, "No such user.")
    if u["id"] == admin["id"]:
        raise HTTPException(400, "You can't delete your own account.")
    if u["role"] == "admin" and not u["disabled"] and await c.auth.admins() <= 1:
        raise HTTPException(400, "Keep at least one active admin.")
    c.hub.kick_session(user_id=uid)
    await c.db.execute("DELETE FROM users WHERE id = ?", (uid,))
    await c.journal.audit("user", f"deleted user {u['username']}", user=admin, ip=ip_of(request), ok=True)
    return {"ok": True}


# ---------------------------------------------------------------- devices
def _dev_or_404(request: Request, device_id: str):
    d = ctx(request).devices.get(device_id)
    if not d:
        raise HTTPException(404, "No such device.")
    return d


@router.get("/devices")
async def devices(request: Request, user: dict = Depends(current)):
    return ctx(request).devices.listing(admin=user["role"] == "admin")


@router.get("/devices/{device_id}")
async def device(device_id: str, request: Request, user: dict = Depends(current)):
    d = _dev_or_404(request, device_id)
    if d.status != "adopted" and user["role"] != "admin":
        raise HTTPException(404, "No such device.")
    return ctx(request).devices.summary(d, admin=user["role"] == "admin")


class DeviceIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    role: str = Field(default="custom", max_length=40, pattern=r"^[a-z0-9_-]+$")
    notes: str = Field(default="", max_length=500)


@router.post("/devices")
async def add_device(body: DeviceIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    d, token = await c.devices.create(name=body.name, role=body.role, notes=body.notes, user=admin, ip=ip_of(request))
    return {"device": c.devices.summary(d), "token": token, "ws_url": ws_url(request)}


class DevicePatch(BaseModel):
    name: str | None = Field(default=None, max_length=60)
    color: str | None = Field(default=None, max_length=24)
    icon: str | None = Field(default=None, max_length=24)
    notes: str | None = Field(default=None, max_length=500)
    sort: int | None = None
    offline_alarm: bool | None = None


@router.patch("/devices/{device_id}")
async def edit_device(device_id: str, body: DevicePatch, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    _dev_or_404(request, device_id)
    d = await c.devices.update_meta(device_id, body.model_dump(exclude_none=True), user=admin, ip=ip_of(request))
    return c.devices.summary(d)


@router.delete("/devices/{device_id}")
async def remove_device(device_id: str, request: Request, purge: bool = False, admin: dict = Depends(need("admin"))):
    _dev_or_404(request, device_id)
    await ctx(request).devices.remove(device_id, purge=purge, user=admin, ip=ip_of(request))
    return {"ok": True}


class AdoptIn(BaseModel):
    name: str | None = Field(default=None, max_length=60)


@router.post("/devices/{device_id}/adopt")
async def adopt(device_id: str, body: AdoptIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    try:
        d = await c.devices.adopt(device_id, name=body.name, user=admin, ip=ip_of(request))
    except KeyError:
        raise HTTPException(404, "That join request is gone.")
    return c.devices.summary(d)


@router.post("/devices/{device_id}/reject")
async def reject(device_id: str, request: Request, admin: dict = Depends(need("admin"))):
    try:
        await ctx(request).devices.reject(device_id, user=admin, ip=ip_of(request))
    except KeyError:
        raise HTTPException(404, "That join request is gone.")
    return {"ok": True}


@router.post("/devices/{device_id}/token")
async def new_device_token(device_id: str, request: Request, admin: dict = Depends(need("admin"))):
    try:
        token, delivered = await ctx(request).devices.rotate_token(device_id, user=admin, ip=ip_of(request))
    except KeyError:
        raise HTTPException(404, "No such device.")
    return {"token": token, "delivered": delivered, "ws_url": ws_url(request)}


class CommandIn(BaseModel):
    cmd: str = Field(max_length=64)
    args: dict[str, Any] | None = None


@router.post("/devices/{device_id}/command")
async def command(device_id: str, body: CommandIn, request: Request, user: dict = Depends(need("operator"))):
    c = ctx(request)
    _dev_or_404(request, device_id)
    try:
        ok, msg = await c.devices.command(device_id, body.cmd, body.args, user=user, ip=ip_of(request))
    except CommandError as e:
        return {"ok": False, "msg": str(e)}
    return {"ok": ok, "msg": msg}


@router.get("/devices/{device_id}/events")
async def device_events(device_id: str, request: Request, before: float | None = None,
                        limit: int = Query(100, le=500), _: dict = Depends(current)):
    return await ctx(request).journal.list_events(device_id, before, limit)


@router.get("/events")
async def all_events(request: Request, before: float | None = None, limit: int = Query(100, le=500),
                     _: dict = Depends(current)):
    return await ctx(request).journal.list_events(None, before, limit)


class AdoptionIn(BaseModel):
    mode: Literal["open", "closed", "timed"]
    minutes: float | None = Field(default=None, ge=1, le=24 * 60)


@router.get("/adoption")
async def adoption(request: Request, _: dict = Depends(need("admin"))):
    return ctx(request).devices.adoption_view()


@router.post("/adoption")
async def set_adoption(body: AdoptionIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    await c.devices.set_adoption(body.mode, body.minutes)
    await c.journal.audit("settings", f"adoption {body.mode}" + (f" for {body.minutes:g} min" if body.minutes else ""),
                          user=admin, ip=ip_of(request), ok=True)
    return c.devices.adoption_view()


@router.post("/adoption/rotate")
async def rotate_join(request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    await c.devices.rotate_join_key()
    await c.journal.audit("settings", "join key replaced", user=admin, ip=ip_of(request), ok=True)
    view = c.devices.adoption_view()
    c.hub.broadcast({"type": "adoption", "adoption": view}, min_role="admin")
    return view


# ---------------------------------------------------------------- alarms
@router.get("/alarms")
async def alarms(request: Request, _: dict = Depends(current)):
    a = ctx(request).alarms
    return {"alarms": a.listing(), "counts": a.counts()}


@router.get("/alarms/history")
async def alarm_history(request: Request, before: float | None = None, limit: int = Query(100, le=500),
                        device: str | None = None, _: dict = Depends(current)):
    return await ctx(request).alarms.history(before, limit, device)


class AckIn(BaseModel):
    keys: list[str] | None = None
    all: bool = False


@router.post("/alarms/ack")
async def ack(body: AckIn, request: Request, user: dict = Depends(need("operator"))):
    c = ctx(request)
    n = await c.alarms.ack(None if body.all else (body.keys or []), user["username"])
    if n:
        await c.journal.audit("alarm", f"acknowledged {n} alarm{'s' if n != 1 else ''}", user=user, ip=ip_of(request),
                              ok=True)
    return {"acked": n}


class ShelveIn(BaseModel):
    key: str
    minutes: float | None = Field(default=None, ge=1, le=7 * 24 * 60)


@router.post("/alarms/shelve")
async def shelve(body: ShelveIn, request: Request, user: dict = Depends(need("operator"))):
    c = ctx(request)
    if not await c.alarms.shelve(body.key, body.minutes, user["username"]):
        raise HTTPException(404, "That alarm is gone.")
    a = c.alarms.alarms.get(body.key)
    await c.journal.audit("alarm", (f"shelved for {body.minutes:g} min: " if body.minutes else "unshelved: ") +
                          (a.text if a else body.key), user=user, ip=ip_of(request), ok=True)
    return {"ok": True}


@router.get("/alarm-rules")
async def alarm_rules(request: Request, _: dict = Depends(current)):
    c = ctx(request)
    defs = []
    for d in c.devices.devices.values():
        if d.status != "adopted":
            continue
        rules = []
        for r in (d.schema or {}).get("alarms", []):
            ov = c.alarms.overrides.get(f"{d.id}:{r['id']}") or {}
            rules.append({**r, "rule_key": f"{d.id}:{r['id']}", "disabled": bool(ov.get("disabled")),
                          "sev_override": ov.get("sev")})
        defs.append({"device_id": d.id, "device_name": d.name, "offline_alarm": d.offline_alarm, "rules": rules})
    return {"defs": defs, "custom": c.alarms.custom}


class RuleIn(BaseModel):
    device_id: str
    metric: str = Field(max_length=128)
    op: Literal["lt", "le", "gt", "ge", "eq", "ne"]
    value: float
    hyst: float = Field(default=0, ge=0)
    delay: float = Field(default=0, ge=0, le=3600)
    sev: Sev = "warning"
    text: str = Field(min_length=1, max_length=200)


class RulePatch(BaseModel):
    op: Literal["lt", "le", "gt", "ge", "eq", "ne"] | None = None
    value: float | None = None
    hyst: float | None = Field(default=None, ge=0)
    delay: float | None = Field(default=None, ge=0, le=3600)
    sev: Sev | None = None
    text: str | None = Field(default=None, min_length=1, max_length=200)
    enabled: bool | None = None


@router.post("/alarm-rules")
async def add_rule(body: RuleIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    _dev_or_404(request, body.device_id)
    row = await c.alarms.add_rule(body.model_dump(), admin["username"])
    await c.journal.audit("settings", f"alarm rule added: {body.text}", user=admin, ip=ip_of(request), ok=True)
    return row


@router.patch("/alarm-rules/{rule_id}")
async def edit_rule(rule_id: int, body: RulePatch, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    fields = body.model_dump(exclude_none=True)
    if "enabled" in fields:
        fields["enabled"] = int(fields["enabled"])
    row = await c.alarms.update_rule(rule_id, fields)
    if not row:
        raise HTTPException(404, "No such rule.")
    await c.journal.audit("settings", f"alarm rule changed: {row['text']}", user=admin, ip=ip_of(request), ok=True)
    return row


@router.delete("/alarm-rules/{rule_id}")
async def delete_rule(rule_id: int, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    await c.alarms.delete_rule(rule_id)
    await c.journal.audit("settings", f"alarm rule {rule_id} deleted", user=admin, ip=ip_of(request), ok=True)
    return {"ok": True}


class OverrideIn(BaseModel):
    rule_key: str = Field(max_length=140)
    disabled: bool = False
    sev: Sev | None = None


@router.put("/alarm-overrides")
async def set_override(body: OverrideIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    await c.alarms.set_override(body.rule_key, body.disabled, body.sev)
    await c.journal.audit("settings", f"alarm {body.rule_key}: " + ("disabled" if body.disabled else
                          f"severity {body.sev}" if body.sev else "default"), user=admin, ip=ip_of(request), ok=True)
    return {"ok": True}


# ---------------------------------------------------------------- history
@router.get("/history/series")
async def series(request: Request, _: dict = Depends(current)):
    c = ctx(request)
    out = []
    for s in c.history.series_list():
        d = c.devices.get(s["device_id"])
        meta = ((d.schema or {}).get("metrics") or {}).get(s["key"], {}) if d else {}
        out.append({**s, "device_name": d.name if d else "(removed device)", "removed": d is None, **meta})
    return out


def _range(frm: float | None, to: float | None) -> tuple[float, float]:
    t1 = to or time.time()
    t0 = frm or t1 - 3600
    if t0 >= t1:
        raise HTTPException(400, "'from' must be before 'to'.")
    return t0, t1


@router.get("/history")
async def history(request: Request, ids: str, frm: float | None = Query(None, alias="from"),
                  to: float | None = None, points: int = Query(1200, ge=50, le=5000), _: dict = Depends(current)):
    c = ctx(request)
    t0, t1 = _range(frm, to)
    sids = [int(x) for x in ids.split(",") if x.strip().isdigit()][:16]
    await c.history.flush()
    return await c.history.query(sids, t0, t1, points)


@router.get("/history.csv")
async def history_csv(request: Request, ids: str, frm: float | None = Query(None, alias="from"),
                      to: float | None = None, _: dict = Depends(current)):
    c = ctx(request)
    t0, t1 = _range(frm, to)
    sids = [int(x) for x in ids.split(",") if x.strip().isdigit()][:16]
    await c.history.flush()
    data = await c.history.query(sids, t0, t1, 5000)
    names = {s["id"]: f"{s['device_id']}:{s['key']}" for s in c.history.series_list()}
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["time_utc", *[names.get(int(k), k) for k in data["series"]]])
    for i, t in enumerate(data["t"]):
        w.writerow([time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t)),
                    *[("" if v["v"][i] is None else v["v"][i]) for v in data["series"].values()]])
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": 'attachment; filename="atm10-history.csv"'})


# ---------------------------------------------------------------- audit
@router.get("/audit")
async def audit(request: Request, before: float | None = None, limit: int = Query(100, le=500),
                kind: str | None = None, device: str | None = None, user: dict = Depends(current)):
    return await ctx(request).journal.list_audit(before=before, limit=limit, kind=kind, device=device,
                                                 is_admin=user["role"] == "admin")


# ---------------------------------------------------------------- notifications
class NotifyIn(BaseModel):
    ntfy_server: str | None = Field(default=None, max_length=200)
    ntfy_topic: str | None = Field(default=None, max_length=100, pattern=r"^[A-Za-z0-9_-]*$")
    ntfy_token: str | None = Field(default=None, max_length=200)
    ntfy_min_sev: Sev | None = None
    push_enabled: bool | None = None


@router.get("/notify")
async def notify_cfg(request: Request, _: dict = Depends(need("admin"))):
    return ctx(request).notifier.public_cfg()


@router.put("/notify")
async def set_notify(body: NotifyIn, request: Request, admin: dict = Depends(need("admin"))):
    c = ctx(request)
    if body.ntfy_server and not body.ntfy_server.startswith(("https://", "http://")):
        raise HTTPException(400, "The ntfy server must start with https:// or http://")
    await c.notifier.update(body.model_dump(exclude_none=True))
    await c.journal.audit("settings", "notification settings changed", user=admin, ip=ip_of(request), ok=True)
    return c.notifier.public_cfg()


@router.post("/notify/test")
async def notify_test(request: Request, user: dict = Depends(current)):
    c = ctx(request)
    if user["role"] != "admin":
        return {"push": await c.notifier._push({"title": "atm10-plc", "body": "Test notification", "sev": "info",
                                                "tag": "test", "url": "/settings", "ts": time.time(), "event": "test"},
                                               "info", user["id"])}
    return await c.notifier.test(user["id"])


class PushKeys(BaseModel):
    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)


class PushIn(BaseModel):
    endpoint: str = Field(max_length=1000, pattern=r"^https://")
    keys: PushKeys
    min_sev: Sev = "warning"


@router.post("/push/subscribe")
async def push_subscribe(body: PushIn, request: Request, user: dict = Depends(current)):
    c = ctx(request)
    await c.db.execute(
        "INSERT INTO push_subs (user_id, endpoint, p256dh, auth, ua, min_sev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, "
        "auth = excluded.auth, min_sev = excluded.min_sev",
        (user["id"], body.endpoint, body.keys.p256dh, body.keys.auth, (request.headers.get("user-agent") or "")[:200],
         body.min_sev, time.time()))
    return {"ok": True}


class EndpointIn(BaseModel):
    endpoint: str = Field(max_length=1000)


@router.post("/push/unsubscribe")
async def push_unsubscribe(body: EndpointIn, request: Request, user: dict = Depends(current)):
    await ctx(request).db.execute("DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?", (body.endpoint, user["id"]))
    return {"ok": True}


@router.post("/push/status")
async def push_status(body: EndpointIn, request: Request, user: dict = Depends(current)):
    row = await ctx(request).db.fetchone("SELECT min_sev FROM push_subs WHERE endpoint = ? AND user_id = ?",
                                         (body.endpoint, user["id"]))
    return {"subscribed": row is not None, "min_sev": row["min_sev"] if row else None}


# ---------------------------------------------------------------- system
@router.get("/system")
async def system(request: Request, _: dict = Depends(need("admin"))):
    c = ctx(request)
    s = c.settings
    size = 0
    for suffix in ("", "-wal"):
        try:
            size += os.path.getsize(str(s.db_path) + suffix)
        except OSError:
            pass
    counts = await c.db.fetchone(
        "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM series) AS series, "
        "(SELECT COUNT(*) FROM hist_raw) AS raw, (SELECT COUNT(*) FROM hist_1m) AS m1, "
        "(SELECT COUNT(*) FROM hist_1h) AS h1, (SELECT COUNT(*) FROM device_events) AS events, "
        "(SELECT COUNT(*) FROM audit) AS audit")
    return {
        "version": __version__, "protocol": PROTOCOL, "python": platform.python_version(),
        "started": c.started, "uptime": time.time() - c.started, "db_bytes": size, "counts": counts,
        "devices_online": c.devices.online_count(), "ui_clients": len(c.hub.clients),
        "updates": {"enabled": s.update_check, "repo": s.github_repo, "refs": s.update_refs,
                    "latest": c.updates.latest, "checked": c.updates.checked, "error": c.updates.error},
        "settings": {"offline_s": s.offline_s, "history_raw_s": s.history_raw_s, "keep_raw_h": s.keep_raw_h,
                     "keep_1m_d": s.keep_1m_d, "keep_1h_d": s.keep_1h_d, "legacy_token": bool(s.legacy_token),
                     "public_url": s.public_url},
    }


@router.post("/system/check-updates")
async def check_updates(request: Request, _: dict = Depends(need("admin"))):
    c = ctx(request)
    await c.devices.refresh_updates()
    return {"latest": c.updates.latest, "error": c.updates.error}


__all__ = ["router", "ROLES", "SEVERITIES", "ALARM_OPS", "role_at_least"]

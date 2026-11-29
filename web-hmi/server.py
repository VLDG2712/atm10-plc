"""
ATM10 chemical plant — web HMI backend.

PLC (CC:Tweaked) ──ws /ws/plc (Bearer PLC_TOKEN)──► server ◄──ws /ws/ui (session cookie)── browsers
See PROTOCOL.md.

Env:
  HMI_PASSWORD  required  password for the web page
  PLC_TOKEN     required  shared secret the PLC sends
  SECRET_KEY    optional  signs session cookies (set it, or everyone is logged out on restart)
  SESSION_HOURS optional  default 12
  OFFLINE_S     optional  seconds without PLC state before "PLC OFFLINE" (default 10)
  DATA_DIR      optional  where audit.log is written (default ./data)
"""
import asyncio, hashlib, hmac, json, os, secrets, time
from collections import deque
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect, Form
from fastapi.responses import FileResponse, RedirectResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

HMI_PASSWORD = os.environ.get("HMI_PASSWORD", "")
PLC_TOKEN = os.environ.get("PLC_TOKEN", "")
if not HMI_PASSWORD or not PLC_TOKEN:
    raise SystemExit("Set HMI_PASSWORD and PLC_TOKEN environment variables.")
SECRET_KEY = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
SESSION_S = int(float(os.environ.get("SESSION_HOURS", "12")) * 3600)
OFFLINE_S = float(os.environ.get("OFFLINE_S", "10"))
DATA_DIR = Path(os.environ.get("DATA_DIR", "./data"))
try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
except OSError as e:
    print(f"WARNING: cannot create {DATA_DIR}: {e}", flush=True)
STATIC = Path(__file__).parent / "static"

COOKIE = "plc_session"
MODES = {"AUTO", "OFF", "HAND"}
CMDS = {"set_mode", "reset", "all_off"}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


# ---------------------------------------------------------------- sessions
def _sign(payload: str) -> str:
    return hmac.new(SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()

def make_session() -> str:
    exp = str(int(time.time()) + SESSION_S)
    return f"{exp}.{_sign(exp)}"

def session_ok(value: str | None) -> bool:
    if not value or "." not in value:
        return False
    exp, sig = value.split(".", 1)
    return hmac.compare_digest(sig, _sign(exp)) and exp.isdigit() and int(exp) > time.time()

def client_ip(scope_headers, fallback: str) -> str:
    fwd = scope_headers.get("x-forwarded-for")
    return fwd.split(",")[0].strip() if fwd else fallback

_fails: dict[str, list[float]] = {}   # ip -> timestamps of failed logins


# ---------------------------------------------------------------- state
class Hub:
    def __init__(self):
        self.state: dict | None = None
        self.last_seen = 0.0
        self.online = False
        self.plc: WebSocket | None = None
        self.uis: set[WebSocket] = set()
        self.next_id = 1
        self.pending: dict[int, tuple] = {}   # id -> (ui socket, audit entry, sent time, browser ref)
        self.audit: deque = deque(maxlen=50)

    def snapshot(self) -> dict:
        return {"type": "state", "plc_online": self.online,
                "last_seen": round(time.time() - self.last_seen, 1) if self.last_seen else None,
                "data": self.state}

    async def broadcast(self, msg: dict):
        dead = []
        for ws in self.uis:
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.uis.discard(ws)

    def add_audit(self, entry: dict):
        self.audit.appendleft(entry)
        self.persist(entry)

    def persist(self, entry: dict):
        # a failing log write must never break a command or a connection
        try:
            with open(DATA_DIR / "audit.log", "a") as f:
                f.write(json.dumps(entry) + "\n")
            self.persist_err = None
        except OSError as e:
            if getattr(self, "persist_err", None) != str(e):
                print(f"WARNING: cannot write {DATA_DIR / 'audit.log'}: {e}  "
                      f"(fix: sudo chown -R 10001:10001 ./data)", flush=True)
            self.persist_err = str(e)

hub = Hub()


async def watchdog():
    while True:
        await asyncio.sleep(1)
        now = time.time()
        if hub.online and now - hub.last_seen > OFFLINE_S:
            hub.online = False
            await hub.broadcast(hub.snapshot())
        for cid, (ws, entry, t0, ref) in list(hub.pending.items()):
            if now - t0 > 10:
                hub.pending.pop(cid, None)
                entry["result"] = "no answer from PLC"
                entry["ok"] = False
                hub.persist(entry)
                await _send(ws, {"type": "ack", "id": cid, "ref": ref, "ok": False, "msg": entry["result"]})
                await hub.broadcast({"type": "audit", "audit": list(hub.audit)})

async def _send(ws, msg):
    try:
        await ws.send_json(msg)
    except Exception:
        pass

@app.on_event("startup")
async def _start():
    asyncio.create_task(watchdog())


# ---------------------------------------------------------------- pages
@app.get("/")
async def index(request: Request):
    if not session_ok(request.cookies.get(COOKIE)):
        return RedirectResponse("/login", status_code=303)
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-store"})

@app.get("/login")
async def login_page():
    return FileResponse(STATIC / "login.html")

@app.post("/login")
async def login(request: Request, password: str = Form(...)):
    ip = client_ip(request.headers, request.client.host if request.client else "?")
    now = time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < 300]
    if len(recent) >= 10:
        return RedirectResponse("/login?locked=1", status_code=303)
    if not hmac.compare_digest(password.encode(), HMI_PASSWORD.encode()):
        recent.append(now); _fails[ip] = recent
        await asyncio.sleep(1.5)
        return RedirectResponse("/login?bad=1", status_code=303)
    _fails.pop(ip, None)
    resp = RedirectResponse("/", status_code=303)
    secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
    resp.set_cookie(COOKIE, make_session(), max_age=SESSION_S, httponly=True, samesite="strict", secure=secure)
    return resp

@app.get("/logout")
async def logout():
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(COOKIE)
    return resp

@app.get("/healthz")
async def healthz():
    return JSONResponse({"ok": True, "plc_online": hub.online})


# ---------------------------------------------------------------- PLC socket
@app.websocket("/ws/plc")
async def ws_plc(ws: WebSocket):
    auth = ws.headers.get("authorization", "")
    token = auth[7:] if auth.lower().startswith("bearer ") else ws.query_params.get("token", "")
    if not hmac.compare_digest(token.encode(), PLC_TOKEN.encode()):
        await ws.close(code=4401)
        return
    await ws.accept()
    if hub.plc is not None:                      # newest PLC connection wins
        try: await hub.plc.close(code=4000)
        except Exception: pass
    hub.plc = ws
    try:
        while True:
            msg = await ws.receive_json()
            t = msg.get("type") if isinstance(msg, dict) else None
            if t == "state":
                hub.state, hub.last_seen = msg, time.time()
                hub.online = True
                await hub.broadcast(hub.snapshot())
            elif t == "ack":
                cid = msg.get("id")
                item = hub.pending.pop(cid, None) if isinstance(cid, int) else None
                if item:
                    ui, entry, _, ref = item
                    entry["ok"], entry["result"] = bool(msg.get("ok")), str(msg.get("msg", ""))[:200]
                    hub.persist(entry)
                    await _send(ui, {"type": "ack", "id": cid, "ref": ref, "ok": entry["ok"], "msg": entry["result"]})
                    await hub.broadcast({"type": "audit", "audit": list(hub.audit)})
    except (WebSocketDisconnect, RuntimeError, ValueError):
        pass
    finally:
        if hub.plc is ws:
            hub.plc = None


# ---------------------------------------------------------------- browser socket
@app.websocket("/ws/ui")
async def ws_ui(ws: WebSocket):
    if not session_ok(ws.cookies.get(COOKIE)):
        await ws.close(code=4401)
        return
    await ws.accept()
    ip = client_ip(ws.headers, ws.client.host if ws.client else "?")
    hub.uis.add(ws)
    await _send(ws, hub.snapshot())
    await _send(ws, {"type": "audit", "audit": list(hub.audit)})
    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict) or msg.get("type") != "cmd":
                continue
            ref = msg.get("ref")
            cmd = msg.get("cmd")
            out = {"type": "cmd", "cmd": cmd, "user": "web " + ip}
            err = None
            if cmd not in CMDS:
                err = "unknown command"
            elif cmd == "set_mode":
                machines = (hub.state or {}).get("machines") or []
                m, mode = msg.get("machine"), msg.get("mode")
                if not (isinstance(m, int) and 1 <= m <= len(machines)) or mode not in MODES:
                    err = "bad machine or mode"
                else:
                    out["machine"], out["mode"] = m, mode
            if err is None and (hub.plc is None or not hub.online):
                err = "PLC offline"
            text = cmd if cmd != "set_mode" else f"set_mode #{msg.get('machine')} -> {msg.get('mode')}"
            entry = {"t": int(time.time()), "ip": ip, "cmd": text, "ok": None, "result": "sent"}
            if err:
                entry["ok"], entry["result"] = False, err
                hub.add_audit(entry)
                await _send(ws, {"type": "ack", "ref": ref, "ok": False, "msg": err})
            else:
                cid = hub.next_id; hub.next_id += 1
                out["id"] = cid
                hub.pending[cid] = (ws, entry, time.time(), ref)
                hub.add_audit(entry)
                try:
                    await hub.plc.send_json(out)
                except Exception:
                    hub.pending.pop(cid, None)
                    entry["ok"], entry["result"] = False, "send to PLC failed"
            await hub.broadcast({"type": "audit", "audit": list(hub.audit)})
    except (WebSocketDisconnect, RuntimeError, ValueError):
        pass
    finally:
        hub.uis.discard(ws)

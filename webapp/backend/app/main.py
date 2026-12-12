"""atm10-plc webapp: FastAPI app factory, background jobs, websockets and the single-page app."""
from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.middleware.base import BaseHTTPMiddleware

from . import __version__
from .alarms import AlarmEngine
from .api import router
from .auth import COOKIE, Auth, public_user
from .config import Settings
from .db import Database
from .devices import DeviceManager
from .history import Recorder
from .hub import Client, Hub
from .journal import Journal
from .notify import Notifier
from .security import Throttle, origin_ok
from .updates import UpdateChecker

log = logging.getLogger("atm10")


class Context:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.started = time.time()
        self.db = Database(settings.db_path)
        self.hub = Hub()
        self.auth = Auth(self.db, settings)
        self.throttle = Throttle()
        self.journal = Journal(self.db, self.hub)
        self.history = Recorder(self.db, settings)
        self.alarms = AlarmEngine(self.db, self.hub)
        self.notifier = Notifier(self.db, settings)
        self.alarms.notifier = self.notifier
        self.updates = UpdateChecker(settings)
        self.devices = DeviceManager(self.db, settings, self.hub, self.journal, self.history, self.alarms, self.updates)
        self.tasks: list[asyncio.Task] = []

    async def start(self) -> None:
        await self.db.open()
        generated = await self.auth.bootstrap()
        if generated:
            log.warning("=" * 64)
            log.warning("No ADMIN_PASSWORD set. First admin: %s / %s", self.settings.admin_user, generated)
            log.warning("Log in and change it under Settings > Account.")
            log.warning("=" * 64)
        await self.devices.load()
        await self.alarms.load()
        await self.history.load()
        await self.journal.load_heads()
        await self.notifier.load()
        self.tasks = [asyncio.create_task(self._every(1, self.devices.watchdog)),
                      asyncio.create_task(self._every(5, self.history.flush)),
                      asyncio.create_task(self._every(60, self.devices.save_states)),
                      asyncio.create_task(self._every(5, self.alarms.tick)),
                      asyncio.create_task(self._every(3600, self._housekeeping, first=60)),
                      asyncio.create_task(self._every(1800, self.devices.refresh_updates, first=5))]

    async def stop(self) -> None:
        for t in self.tasks:
            t.cancel()
        with contextlib.suppress(Exception):
            await self.history.flush(final=True)
        with contextlib.suppress(Exception):
            await self.devices.save_states()
        await self.notifier.close()
        await self.updates.close()
        await self.db.close()

    async def _every(self, seconds: float, fn, first: float | None = None) -> None:
        await asyncio.sleep(seconds if first is None else first)
        while True:
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("background job %s failed", getattr(fn, "__name__", fn))
            await asyncio.sleep(seconds)

    async def _housekeeping(self) -> None:
        s = self.settings
        await self.history.prune()
        await self.journal.prune(s.keep_events_d * 86400, s.keep_audit_d * 86400)
        await self.auth.prune()
        await self.db.execute("DELETE FROM alarm_log WHERE ts < ?", (time.time() - s.keep_audit_d * 86400,))


CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "font-src 'self' data:; connect-src 'self' {ws}; worker-src 'self'; manifest-src 'self'; "
       "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'")


class Guard(BaseHTTPMiddleware):
    """Security headers on everything; same-origin check on every state-changing API call."""

    async def dispatch(self, request: Request, call_next):
        s: Settings = request.app.state.ctx.settings
        if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            fetch_site = request.headers.get("sec-fetch-site")
            if not (origin_ok(origin, request.headers.get("host"), s.allowed_origins, s.public_url)
                    or (origin is None and fetch_site in (None, "same-origin"))):
                return JSONResponse({"detail": "Cross-site request refused."}, status_code=403)
        response: Response = await call_next(request)
        host = request.headers.get("host", "")
        h = response.headers
        h.setdefault("Content-Security-Policy", CSP.format(ws=f"wss://{host} ws://{host}"))
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "same-origin")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        h.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        return response


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    ctx = Context(settings)

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        await ctx.start()
        try:
            yield
        finally:
            await ctx.stop()

    app = FastAPI(title="atm10-plc", version=__version__, docs_url=None, redoc_url=None, openapi_url=None,
                  lifespan=lifespan)
    app.state.ctx = ctx
    app.add_middleware(Guard)
    app.include_router(router)

    @app.get("/healthz")
    async def healthz():
        return {"ok": True, "version": __version__, "devices_online": ctx.devices.online_count()}

    # ------------------------------------------------------------ websockets
    @app.websocket("/ws/plc")
    async def ws_plc(ws: WebSocket):
        await ctx.devices.serve(ws, ws.client.host if ws.client else "?")

    @app.websocket("/ws/ui")
    async def ws_ui(ws: WebSocket):
        s = ctx.settings
        if not origin_ok(ws.headers.get("origin"), ws.headers.get("host"), s.allowed_origins, s.public_url):
            await ws.close(code=4403)
            return
        found = await ctx.auth.lookup(ws.cookies.get(COOKIE))
        if not found:
            await ws.close(code=4401)
            return
        user, sess = found
        await ws.accept()
        client = Client(ws=ws, user=user, session_id=sess["id"])
        admin = user["role"] == "admin"
        ctx.hub.send(client, {
            "type": "snapshot", "me": public_user(user), "time": time.time(),
            "devices": ctx.devices.listing(admin=admin),
            "alarms": ctx.alarms.listing(), "counts": ctx.alarms.counts(),
            "adoption": ctx.devices.adoption_view() if admin else None,
        })

        async def on_message(c: Client, msg: dict) -> None:
            if msg.get("type") == "ping":
                again = await ctx.auth.lookup(c.ws.cookies.get(COOKIE))
                if not again:
                    ctx.hub.kick_session(session_id=c.session_id)
                    return
                if again[0]["role"] != c.user["role"]:
                    c.user = again[0]
                ctx.hub.send(c, {"type": "pong", "time": time.time()})

        await ctx.hub.run_client(client, on_message)

    # ------------------------------------------------------------ the app itself (built frontend)
    static: Path = settings.static_dir

    def file(name: str, cache: str) -> Response:
        p = (static / name).resolve()
        if not str(p).startswith(str(static.resolve())) or not p.is_file():
            return JSONResponse({"detail": "Not found"}, status_code=404)
        return FileResponse(p, headers={"Cache-Control": cache})

    @app.get("/assets/{path:path}")
    async def assets(path: str):
        return file(f"assets/{path}", "public, max-age=31536000, immutable")

    @app.get("/{path:path}")
    async def spa(path: str):
        if path.startswith(("api/", "ws/")):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        if path and (static / path).is_file() and not path.startswith("."):
            no_cache = path in ("sw.js", "manifest.webmanifest", "theme-init.js")
            return file(path, "no-cache" if no_cache else "public, max-age=86400")
        if "." in path.rsplit("/", 1)[-1]:
            return JSONResponse({"detail": "Not found"}, status_code=404)     # a missing file, not an app route
        if not (static / "index.html").is_file():
            return JSONResponse({"detail": "Frontend not built: run npm run build in webapp/frontend"}, status_code=503)
        return file("index.html", "no-cache")

    return app

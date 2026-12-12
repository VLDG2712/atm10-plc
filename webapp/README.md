# Webapp: the control room in your browser

Watch and run every PLC from a browser or phone: a live piping diagram of the chemical plant, the
fusion reactor's start sequence, the night-skip station, alarms with notifications, history charts,
users with roles, and an audit trail of everything done from the web. New in-game computers ask to
join and you approve them on the Devices page; any computer that describes itself (see
[PROTOCOL.md](PROTOCOL.md)) gets a page without touching the webapp.

<p align="center">
  <img src="screenshots/main-page-pc.png" alt="Plant overview on a PC" width="68%">
  &nbsp;
  <img src="screenshots/main-page-phone.gif" alt="The app on a phone" width="24%">
</p>

```
 in-game computers                          your server (Docker)                      you
┌──────────────┐  outbound websocket   ┌───────────────────────────┐   HTTPS     ┌──────────────┐
│ chem-plc     │──── wss /ws/plc ─────►│ FastAPI + SQLite          │◄────────────│ browser, PWA │
│ fusion-plc   │   join key → pending  │  devices, alarms, history │  /ws/ui     │ on the phone │
│ celestial    │   approved → token    │  users, audit, push/ntfy  │────────────►│              │
│ your own …   │◄─── commands + acks ──│  serves the web UI        │  live data  └──────────────┘
└──────────────┘                       └───────────────────────────┘
```

The computers connect **out** to the server, so nothing in the Minecraft world has to be reachable.
The old [`web-hmi/`](../web-hmi/README.md) still works; this replaces it (see
[Moving from web-hmi](#moving-from-web-hmi)).

## What's in it

- **Plant**: device tiles, the chemical plant as a live P&ID (pipes flow while a machine runs, tank
  levels with START/STOP marks, click a machine to change its mode or levels), the reactor, active
  alarms and the latest PLC events.
- **Devices**: approve or reject computers that ask to join, add one by hand (you get a token and a
  ready config snippet), rename, change the token, reboot, update its software, remove.
- **Device pages**: made for the chem PLC, the fusion PLC, the celestial station and the item farm; generated from
  the device's own description for anything else. Each has trends, its event log and settings.
- **Alarms**: ISA-18.2 style (delay, hysteresis, acknowledge, shelve, cleared-but-unacknowledged).
  Rules come from the PLCs; admins can change a rule's severity, switch it off, or add their own
  rules on any recorded value. Notifications by browser push and/or [ntfy](https://ntfy.sh).
- **Trends**: every value the PLCs report, every 5 s for two days, then minute and hour averages for
  30 days and two years. Up to 8 lines, two unit axes, CSV export.
- **Events**: the audit trail (who did what, from where, and what the PLC answered) and every PLC's
  own log in one place.
- **Users**: viewer (watch), operator (run the plant), admin (devices, users, settings).
- Light and dark theme, phone layout, installable as an app (PWA), keyboard palette (Ctrl+K).

## Safety model

- **The PLC stays the authority.** The web only asks; every command is checked twice, by the server
  against the device's description (type, range, role) and by the PLC itself (interlocks, E-stop,
  limits). Refusals come back with the PLC's reason.
- **Local lockout:** press **W** on a PLC computer (chem PLC: also SETTINGS → Web remote) and it
  refuses every web command except "identify". The web shows "Web control off" and greys out the
  buttons.
- **Offline is visible:** a computer that sends nothing for 10 s shows as offline with its last
  known values, its controls disabled, and after 20 s an alarm.
- **If the server dies** the PLCs keep running and retry every 10 s.
- Dangerous actions (stop the reactor, all machines off, reboot) need a press-and-hold or a
  confirmation. Every command is in the audit trail with user, address and result.
- Software updates install only from the refs in `UPDATE_REFS` (default `main`), on both sides.
- Logins: scrypt password hashes, server-side sessions, lockout after repeated failures, same-origin
  checks on every change and on the live socket, strict Content-Security-Policy.

## 1. Install

Pick one. All of them run the same app; the database and settings stay put when you update.

| Method | For | Update |
|---|---|---|
| [Proxmox LXC](#proxmox-lxc-one-command) | Proxmox VE: one command makes a small Debian container with everything in it | `pct exec <id> -- atm10-plc-webapp` |
| [Docker Compose](#docker-compose) | Any machine with Docker (also a Pi 4/5, Unraid, TrueNAS, Windows/macOS with Docker Desktop) | `git pull && docker compose up -d --build` |
| [Docker image](#prebuilt-docker-image) | Same, without building: pull the published image | `docker compose pull && docker compose up -d` |
| [Debian/Ubuntu script](#debianubuntu-bare-metal-vm-or-lxc) | A VM, an existing LXC or bare metal, as a systemd service | `sudo atm10-plc-webapp` |
| [Manual](#manual-any-linux) | Other distros, or to see every step | `git pull`, rebuild, restart |

Needs: about 100 MB RAM while running (1 GB while building the web UI), 1 GB disk plus history
(it is thinned out over time, so it levels off at some tens of MB per PLC), amd64 or arm64.

The first start creates the admin account. Set `ADMIN_PASSWORD` beforehand or let it print a random
one in the log; log in and change it under **Settings → Account**. Then set up the proxy (step 2).

### Proxmox LXC (one command)

In the Proxmox host's shell:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/webapp/deploy/proxmox-lxc.sh)"
```

It creates an unprivileged Debian 13 container (1 core, 1 GB RAM, 6 GB disk, DHCP on `vmbr0`,
starts on boot), installs the webapp in it with the Debian/Ubuntu script below and prints the
address and the admin password. Change the defaults with variables in front:

```bash
CTID=150 IP=192.168.1.50/24 GW=192.168.1.1 STORAGE=local-zfs RAM=1536 \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/webapp/deploy/proxmox-lxc.sh)"
```

`CTID`, `CT_NAME`, `STORAGE`, `TSTORAGE` (template storage), `BRIDGE`, `IP`, `GW`, `CORES`, `RAM`,
`SWAP`, `DISK`, `REF` (branch or tag). Settings are in `/etc/atm10-plc/webapp.env` inside the
container (`pct enter <id>`).

### Docker Compose

```bash
git clone https://github.com/VLDG2712/atm10-plc && cd atm10-plc/webapp
cp .env.example .env && nano .env              # ADMIN_PASSWORD now; proxy settings later
mkdir -p data && sudo chown 10001:10001 data   # the container runs as uid 10001
docker compose up -d --build                   # the first build takes a few minutes
docker compose logs                            # admin password, if you left it empty
curl http://localhost:8080/healthz             # {"ok":true,"version":"2.0.0","devices_online":0}
```

Back up `data/` (one SQLite file plus its WAL). On Windows/macOS use Docker Desktop and skip the
`chown`.

### Prebuilt Docker image

The repository's CI publishes `ghcr.io/vldg2712/atm10-plc-webapp` for amd64 and arm64
(`:latest` from main, `:X.Y.Z` from tags `webapp-vX.Y.Z`). No clone or build needed, only a folder:

```yaml
# docker-compose.yml
services:
  atm10-plc:
    image: ghcr.io/vldg2712/atm10-plc-webapp:latest
    container_name: atm10-plc
    restart: unless-stopped
    ports: ["8080:8080"]
    env_file: .env          # copy .env.example from this folder
    volumes: ["./data:/data"]
```

Or with plain Docker (Podman works the same):

```bash
docker run -d --name atm10-plc --restart unless-stopped -p 8080:8080 \
  -e ADMIN_PASSWORD='something long' -v "$PWD/data:/data" ghcr.io/vldg2712/atm10-plc-webapp:latest
```

### Debian/Ubuntu (bare metal, VM or LXC)

Debian 13 or Ubuntu 24.04 and newer (needs Python 3.12+):

```bash
curl -fsSL https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/webapp/deploy/install.sh | sudo bash
```

It installs to `/opt/atm10-plc` with its own Python environment, builds the web UI (it downloads
Node.js 22 just for that if the system's is older), and runs it as the `atm10-plc-webapp` systemd
service under its own user, sandboxed. Settings: `/etc/atm10-plc/webapp.env` (then
`systemctl restart atm10-plc-webapp`). Data: `/var/lib/atm10-plc`. Logs:
`journalctl -u atm10-plc-webapp -f`.

`--port 8090`, `--ref <branch|tag>` and `--src <checkout>` (install from a local copy) change the
defaults. Later: `sudo atm10-plc-webapp` updates, `--uninstall` removes the app but keeps data and
settings, `--purge` removes everything.

### Manual (any Linux)

Python 3.12+ and Node.js 20.19+ (only for the build):

```bash
git clone https://github.com/VLDG2712/atm10-plc && cd atm10-plc/webapp
(cd frontend && npm ci && npm run build)
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
cp .env.example .env && set -a && . ./.env && set +a
cd backend && DATA_DIR=../data ../.venv/bin/uvicorn app.main:create_app --factory \
  --host 0.0.0.0 --port 8080 --proxy-headers
```

Run **one** process (no `--workers`): live state is kept in memory. Wrap it in your init system of
choice; `deploy/install.sh` shows a hardened systemd unit.

### Whichever you picked

- Port 8080 should only be reachable by the reverse proxy: firewall it to the proxy's address (or
  publish it as `127.0.0.1:8080:8080` when the proxy runs on the same Docker host).
- Once the proxy works, set `FORWARDED_ALLOW_IPS` to the proxy's IP (only it may say which client
  address and scheme a request came from; login lockout is per client address) and `PUBLIC_URL` to
  the https address. Leave `PUBLIC_URL` empty while you test over plain `http://<ip>:8080`.
- Updates migrate the database by themselves.

## 2. Reverse proxy (Nginx Proxy Manager)

Proxy host, e.g. `plc.example.com` → `http://<server-ip>:8080`:

- **Websockets Support: ON** (the PLCs and the browser both use websockets)
- SSL with Force SSL. Browser push and "install as app" need HTTPS.
- Optional: an access list or Tailscale-only if it shouldn't be on the internet. The PLCs need to
  reach it from the Minecraft server.

## 3. Let the Minecraft server reach it (CC:Tweaked HTTP rules)

CC:Tweaked blocks private and LAN addresses by default. Stop the server, edit
`<world>/serverconfig/computercraft-server.toml` and add an allow rule **above** the `$private` deny
rule (the first matching rule that sets `action` wins):

```toml
[[http.rules]]
    host = "plc.example.com"
    action = "allow"

[[http.rules]]
    host = "$private"
    action = "deny"
```

With a raw LAN address use that address as `host`. In `[http]`, `enabled` and `websocket_enabled`
must stay `true` (the default). Rules match the hostname, so split DNS to a LAN address works.

## 4. Connect the computers

Install or update each role first (`install chem-plc`, `install fusion-plc`, `install celestial`,
see the [main README](../README.md)); the web link comes with it. Then on each computer:

```
webcfg wss://plc.example.com/ws/plc atj_...your join key...
reboot
```

The join key is on the **Devices** page (copy button, or "config.lua" for the same thing as a
`web = {...}` block). The computer appears under **Waiting for approval** with its id, label,
software version and what it can do. Name it and press **Approve**: the server sends it its own
token, which it stores in `/web.db`, and it starts sending data right away. **Reject** keeps it out
until you delete the rejection.

- **New computers can join**: Always / 15 min / Never. "Never" refuses the join key; computers that
  already have a token are not affected. Change the join key any time (the reload button); that
  doesn't affect approved computers either.
- **Add device** by hand instead: you get a device token (shown once) and the snippet for the
  computer, and it's approved as soon as it connects.
- A computer that dropped its token (`webcfg forget`) and joins again shows as *asking again*;
  approving it keeps its name and history. A wiped computer counts as a new one.

`webcfg` without arguments shows the current settings. `webcfg off|on` switches the link,
`webcfg remote on|off` allows or refuses web commands (same as W), `webcfg reset` goes back to
`config.lua`. Instead of `webcfg` you can set `web = { enabled = true, url = ..., token = ... }` in the
role's `config.lua`.

## 5. Using it

**Roles**

| Role | Can |
|---|---|
| viewer | see everything except users and server settings |
| operator | also send commands, acknowledge and shelve alarms |
| admin | also approve/remove devices, update and reboot them, edit alarm rules, users and notifications |

**Commands** come from the PLC's description. The chem PLC takes machine modes, START/STOP levels,
HAND overflow limit and signal timeout, all-off and fault reset; its SETTINGS page in the game
updates when they change from the web. The fusion PLC takes start, stop, reset, AUTO/HAND and the
HAND rate. The celestial station takes a manual sunrise pulse (refused unless it's night there).

**System commands** on every v2 computer: **Identify** (banner on its screen for 15 s, and a chime if
a speaker is attached), **Reboot**, **Update**. Update downloads the installer from the chosen ref
on GitHub, installs the role at that exact commit (changed files are kept in `/.backup/`), keeps
your config files, and reboots. The PLC stops its scan first: the chem PLC switches its machines off,
the fusion PLC stops firing the laser (the reactor keeps its current injection rate while the computer
restarts). The device page shows the installed commit and how far behind it is.

**Alarms**: acknowledge (operator), shelve for a while (it still records, but stays quiet), and
under **Rules** switch a PLC's rule off, change its severity, or add a rule like
"Chemical plant: tank.H2 < 0.15 for 30 s". A device that goes offline raises an alarm after 20 s
(per device, switchable in its settings).

**Notifications** (Settings): browser push, switched on per browser (on iPhone, add the app to the
home screen first), and ntfy for everyone: server, topic, optional token and the lowest severity to send.
"Send a test" checks both. Repeated alarms are throttled (5 minutes per alarm).

## Moving from web-hmi

1. Put `HMI_PASSWORD` and `PLC_TOKEN` from `web-hmi/.env` into `webapp/.env` (as `ADMIN_PASSWORD`
   or `HMI_PASSWORD`, and `PLC_TOKEN`). Stop the old container and start this one on the same port,
   or point the proxy host at it.
2. The chem PLC as it is now connects with `PLC_TOKEN` and shows up as **Legacy PLC** (view and the
   old commands work).
3. Update the computers (`install chem-plc` etc.) and connect them with the join key as above. Once
   the chem PLC is approved you can remove `PLC_TOKEN` from `.env`.

The updated PLCs still talk to the old `web-hmi` too, if you go back.

**Celestial station:** its settings moved from the top of `celestial.lua` into `config.lua`. After
`install celestial`, the old file is in `/.backup/celestial.lua`; the station reads relay and side
from it until you copy them into `config.lua`, and says so in its log.

## Your own devices

Any CC computer can join: open the websocket, send a `hello` with a schema (values with units,
commands with typed arguments and the role they need, alarm rules, and widgets for its page) and then
its state every second. [PROTOCOL.md](PROTOCOL.md) has the full message reference and a short
working example. `lib/weblink.lua` does all of that for you in CC:Tweaked.

## Development

```bash
# backend, with a fresh database in ./data
cd webapp/backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
ADMIN_PASSWORD="correct horse battery" UPDATE_CHECK=0 \
  uvicorn app.main:create_app --factory --reload --port 8080
pytest -q

# frontend with hot reload on :5173 (proxies /api and /ws to :8080)
cd webapp/frontend && npm ci && npm run dev
npm run typecheck

# real PLCs without Minecraft: runs the Lua code against a simulated plant
python3 tools/ccsim/ccsim.py --url ws://127.0.0.1:8080/ws/plc --key atj_...
```

`python3 tools/ccsim/e2e.py` runs the whole chain as a test: server, the three PLC programs, join,
approval, commands, the reactor start, a remote reboot, history and audit. CI
([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs it on every push, together with
the Lua syntax check, the backend tests, the frontend build and a Docker smoke test.

[`tools/ccsim/`](../tools/ccsim/README.md) runs the unmodified chem PLC, fusion PLC, celestial station and item farm
code in a Lua 5.2 VM with an emulated CraftOS and a small plant model, connected to the
webapp exactly like in the game.

`npm run build:demo` builds `frontend/dist-demo/index.html`: one self-contained file with the
whole UI and an in-browser simulation of the server and plant (`src/demo/`), for showing the app
without a server.

## Files

| Path | What |
|---|---|
| `backend/app/main.py` | App factory, middleware (origin check, security headers), sockets, static files |
| `backend/app/api.py` | REST API |
| `backend/app/devices.py` | Device sockets: join, approve, tokens, commands with acks, watchdog |
| `backend/app/alarms.py` | Alarm engine |
| `backend/app/history.py` | Tiered history recorder and queries |
| `backend/app/notify.py` | ntfy and web push |
| `backend/app/auth.py`, `security.py` | Users, sessions, password hashing, throttling |
| `backend/app/db.py` | SQLite with migrations |
| `backend/tests/` | End-to-end tests through HTTP and websockets |
| `frontend/src/` | React app: `features/` per page, `ui/` components, `lib/` data and live socket |
| `frontend/src/demo/` | Server and plant simulation for the demo build only |
| `PROTOCOL.md` | Messages between computers, server and browser |
| `Dockerfile`, `docker-compose.yml`, `.env.example` | Docker deployment and all settings |
| `deploy/install.sh`, `deploy/proxmox-lxc.sh` | systemd install for Debian/Ubuntu, and the Proxmox LXC creator |
| `../.github/workflows/ci.yml` | CI: Lua check, tests, builds, end-to-end, then the multi-arch image on ghcr.io |

## Caveats

- **Chunk loading:** when nobody is online the PLCs only run if their chunks are force-loaded (FTB
  Chunks: claim and force-load, and enable offline force-loading in its server config). Otherwise
  everything goes offline when you log off.
- Device tokens are stored in plaintext in `/web.db` on each computer, so anyone with access to the
  world files can read them. Change one from the device's settings; the computer gets the new one
  over its live connection.
- TLS ends at the proxy; port 8080 itself is plain HTTP.
- History is sampled every 5 s: for faster signals use the PLC's own HMI.

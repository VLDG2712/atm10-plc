# Web HMI (remote view + control)

> Superseded by the [webapp](../webapp/README.md) (all PLCs, adoption, alarms, history, users).
> This one keeps working, also with updated PLCs; see
> [Moving from web-hmi](../webapp/README.md#moving-from-web-hmi).

Browser version of the in-game HMI. The PLC computer in Minecraft opens an
**outbound** websocket to this server and pushes its state every second; your
browser connects to the same server. Commands you click (AUTO/OFF/HAND, RESET,
ALL OFF) go back down the same socket and the PLC answers with an ack.

```
CC PLC computer ──wss /ws/plc (Bearer PLC_TOKEN)──►  server.py  ◄──wss /ws/ui (login cookie)── Firefox / phone
```

Tabs: **OVERVIEW** (tank bars with START/STOP marks, machine state + mode
buttons), **EVENTS** (audit log of every web command + PLC event log),
**DIAGNOSTICS** (raw PLC stats, signals, relays).

## Safety model

- The PLC stays the authority. The web only *asks*; the engine validates
  every command (E-stop latched → RESET refused, unknown machine → refused).
- In-game **SETTINGS → Web remote: VIEW ONLY** makes the PLC refuse all web
  commands. The page shows a banner and greys the buttons.
- If the game/chunk/PLC stops sending for 10 s, the page shows **PLC OFFLINE**
  and disables controls. Values shown are the last known.
- If the web server dies, the PLC just keeps running and retries every 10 s.
- HAND asks for confirmation in the browser (it ignores tank levels, only the
  overflow limit stops it).
- Every command is logged with time + client IP in `data/audit.log`.

## 1. Run the server (Docker, homelab LXC/VM/Pi)

```bash
cd web-hmi
cp .env.example .env
mkdir -p data && sudo chown 10001:10001 data   # container runs as uid 10001, must be able to write audit.log
openssl rand -hex 32   # run twice: one for PLC_TOKEN, one for SECRET_KEY
nano .env              # set HMI_PASSWORD, PLC_TOKEN, SECRET_KEY, FORWARDED_ALLOW_IPS
docker compose up -d --build
curl http://localhost:8080/healthz      # -> {"ok":true,"plc_online":false,...}
```

`FORWARDED_ALLOW_IPS` = the IP of your reverse proxy. Login lockout
(10 wrong passwords / 5 min) is per client IP, so only the proxy may set
`X-Forwarded-For`; otherwise anyone could fake their IP.

Port 8080 should only be reachable from the proxy. If NPM runs on the same
host, change the compose port to `"127.0.0.1:8080:8080"`; otherwise firewall
it to the proxy's IP.

Without Docker: `pip install -r requirements.txt`, export the same variables,
`uvicorn server:app --host 0.0.0.0 --port 8080 --proxy-headers`.

## 2. Reverse proxy (Nginx Proxy Manager)

Proxy host e.g. `hmi.example.com` → `http://<server-ip>:8080`
- **Websockets Support: ON** (required, both sockets are websockets)
- SSL: your wildcard cert, Force SSL on
- Optional: Access list / Tailscale-only if you don't want it on the internet

Inside your LAN, AdGuard split-DNS points the name at NPM, so the same URL
works at home and outside.

## 3. Allow the Minecraft server to reach it (CC:Tweaked HTTP rules)

CC:Tweaked blocks private/LAN IPs by default. Edit
`<world>/serverconfig/computercraft-server.toml` **while the server is stopped**
and add an allow rule **above** the `$private` deny rule (matching rules are
merged top to bottom and the first one that sets `action` wins — verified in
CC:Tweaked's `AddressRule`/`PartialOptions` source):

```toml
[[http.rules]]
    host = "hmi.example.com"
    action = "allow"

[[http.rules]]
    host = "$private"
    action = "deny"
```

If you point the PLC at a raw LAN IP instead, use that IP as `host`.
In the `[http]` section, `enabled` and `websocket_enabled` must be `true`
(default). The name matches by hostname, so split DNS to a LAN IP is fine.

## 4. Turn it on in the PLC

`computers/chem-plc/config.lua`:

```lua
web = {
  enabled = true,
  url = "wss://hmi.example.com/ws/plc",
  token = "<same PLC_TOKEN as in .env>",
  remote_control = true,   -- default for the SETTINGS switch
  period = 1, retry_s = 10,
},
```

Restart the PLC computer (Ctrl+R). DEBUG tab → `web:` line should go
`connecting` → `online`. The web header LED **PLC** turns green.

## 5. Use it

Open `https://hmi.example.com`, log in with `HMI_PASSWORD`. Works in
Firefox and on a phone (narrow layout hides the START/STOP column).

## Caveats

- **Chunk loading:** when nobody is online, the PLC (and tank transmitters)
  only run if their chunks are force-loaded (FTB Chunks: claim + force-load;
  check that *offline* force-loading is enabled in the FTB Chunks server
  config, it is a separate setting). Otherwise the page will say PLC OFFLINE
  as soon as you log off.
- The token sits in plaintext in `config.lua` on the server's disk; anyone
  with access to the world files can read it. Rotate it by changing `.env`
  and `config.lua` together.
- One PLC at a time: if a second computer connects with the token, the newest
  connection wins.
- No HTTPS on 8080 itself; TLS is terminated at the proxy.

## Files

| File | What |
|------|------|
| `server.py` | FastAPI app: login, `/ws/plc`, `/ws/ui`, audit, offline watchdog |
| `static/` | `index.html`, `app.js`, `style.css` (smooth stone / deepslate themes), `login.html` |
| `PROTOCOL.md` | JSON messages between PLC, server and browser |
| `Dockerfile`, `docker-compose.yml`, `.env.example` | deployment |

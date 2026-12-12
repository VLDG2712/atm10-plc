# Device protocol v2

How an in-game computer talks to the webapp. `lib/weblink.lua` implements the device side, so a new
PLC only needs a schema, an `export()` function and a `command()` function (see
[Writing your own device](#writing-your-own-device)).

All messages are JSON text frames on one websocket that the **computer opens** (outbound only, so
nothing in the Minecraft server has to be reachable from outside).

```
[CC computer] ──wss /ws/plc  Authorization: Bearer <credential>──► [webapp] ◄──wss /ws/ui (login cookie)── [browser]
```

## Credentials

| Credential | Looks like | What happens |
|---|---|---|
| Device token | `atd_…` | Issued when an admin adopts the computer, or by **Add device**. Stored hashed on the server. |
| Join key | `atj_…` | Shared key from the Devices page. The computer shows up as **Pending** until an admin approves or rejects it. |
| Legacy token | `PLC_TOKEN` in `.env` | Protocol v1 compatibility: a PLC configured for the classic `web-hmi` keeps working as the device "Legacy PLC". |

A token the webapp issued is saved in `/web.db` on the computer together with the URL it came from,
and is never sent to a different URL.

## Connection life cycle

```
computer                                   webapp
   │ ── websocket (Bearer credential) ──────► │  accepted, then:
   │ ── hello {role, iid, schema, …} ───────► │
   │ ◄────────────── welcome {id, name} ───── │  device token / legacy token
   │ ◄────────────── pending {msg} ────────── │  join key: waits for an admin
   │ ◄──── adopted {id, name, token} ──────── │  admin approved: token saved, now online
   │ ── state {…} every `period` s ────────► │
   │ ◄────────────── cmd {id, cmd, args} ──── │
   │ ── ack {id, ok, msg} ──────────────────► │
```

Close codes from the webapp (the computer reacts as listed):

| Code | Meaning | Computer |
|---|---|---|
| 4400 | Protocol error (bad JSON, no hello) | retries after `retry_s` |
| 4401 | Credential not accepted | saved device token: drops it and retries with the configured key in 2 s. Otherwise waits 60 s |
| 4403 | Removed or rejected by an admin | drops the saved token; waits 60 s (removed) or 5 min (rejected) |
| 4408 | No hello within 10 s | retries |
| 4409 | A newer connection with the same token took over | waits 30 s |
| 4413 | Message too large (limit 256 KiB) | retries |
| 4429 | More than 20 messages per second | retries |

## Computer → webapp

### `hello` (first message)

```json
{ "type": "hello", "v": 2,
  "role": "fusion-plc", "name": "Fusion reactor", "label": "FUSION_PLC", "cid": 14,
  "iid": "9f2c51…(32 hex, random, kept in /web_iid.db)",
  "period": 1, "remote": true,
  "fw": { "lib": "2.0.0", "role": "fusion-plc", "ref": "main", "sha": "3846726…", "installed": 1765400000000,
          "last_update": { "ok": true, "ref": "main", "t": 1765400000000 } },
  "caps": ["identify", "reboot", "update", "remote"],
  "schema": { … } }
```

`iid` identifies the computer across reconnects while it is pending; `cid` and `label` are shown to
the admin so they can tell computers apart. `fw` comes from `/.atm10-plc.db`, which `install.lua`
writes.

### `state` (every `period` seconds)

```json
{ "type": "state", "v": 2, "seq": 812, "remote": true,
  "…role specific fields…": "…",
  "metrics": { "rate": 24, "storage": 0.62, "fuel.D2": 0.81 },
  "log": ["  123.4  RUNNING: ignited", "…"] }
```

* `metrics`: flat `key → number`. Every key is recorded for the history charts. Booleans as 0/1.
* `log`: newest first, up to 30 lines. The webapp timestamps new lines as they arrive.
* `remote`: whether the computer currently takes web commands (local switch, W key).
* `identify`: true while the computer shows its identify banner.

Protocol v1 devices (the classic chem PLC) send `state` without a `hello`; the webapp fills in the
chem-plc schema for them.

### `ack`

`{ "type": "ack", "id": 7, "ok": true, "msg": "Separator water: AUTO -> OFF" }`, answer to a `cmd`.

### `ping`

Sent every 20 s while pending, to keep proxies from closing an idle socket.

## Webapp → computer

| Message | Fields |
|---|---|
| `welcome` | `id`, `name`, `time` |
| `pending` | `msg` |
| `adopted` | `id`, `name`, `token`: save the token, then behave as after `welcome` |
| `rename` | `name` |
| `rejected` / `revoked` | `msg`, followed by close code 4403 |
| `cmd` | `id`, `cmd`, `args`, `user`; the args are also copied next to `cmd` for v1 devices |

The webapp checks every command against the device's schema (command exists, user role, argument
types and ranges) **before** sending it. The computer checks again and has the last word: it refuses
everything except `sys.identify` while its remote switch is off.

### System commands (handled by `weblink.lua`)

| Command | Role | Effect |
|---|---|---|
| `sys.identify` | operator | Banner on the computer's screen for 15 s, speaker rings if attached |
| `sys.reboot` | admin | Outputs to their safe state, reboot |
| `sys.update` `{ref}` | admin | Outputs to their safe state, download `install.lua` from `ref`, run `install <role> --ref <ref>` (config files are kept), reboot. `ref` must be in `web.update_refs` on the computer **and** in `UPDATE_REFS` on the server |

## Schema

```lua
{
  title = "Fusion reactor",    -- default page title
  view  = "fusion-plc",        -- a page the webapp has for this role; otherwise widgets are used
  icon  = "atom",              -- flask, atom, sun, cpu, gauge, factory, zap, flame, droplet
  metrics  = { rate = { label = "Injection rate", unit = "mB/t", group = "Reactor" } },
  commands = { … },
  alarms   = { … },
  widgets  = { … },
}
```

### `metrics`

`key → { label, unit, scale, digits, min, max, kind = "bool" | "temp", group, tag }`. `scale`
multiplies for display (0..1 with `scale = 100` shows as %). `kind = "temp"` values are Kelvin and are
shown in the viewer's unit. Keys that are sent but not described are still recorded.

### `commands`

```lua
{ id = "set_hand_rate", label = "HAND rate", role = "operator",      -- viewer | operator | admin
  danger = false, confirm = "Ask this first", confirm_when = { mode = "HAND" },
  args = { rate = { t = "int", min = 2, max = 98, step = 2 } } }
```

Argument types: `int`, `num` (`min`, `max`, `step`), `enum` (`values`), `bool`, `str` (`max_len`,
default 64). Unknown arguments are refused.

### `alarms`

Evaluated by the webapp on every `state`:

```lua
{ id = "low", each = "tanks", key = "tag", path = "level", op = "lt", value = 0.10, hyst = 0.02,
  delay = 30, sev = "warning", text = "{name} below 10 %" }
```

* `path`: dotted path into the state (`links.CHEM.lost`); with `each`, relative to every element of
  that array, and the alarm is raised per element (named by `key`).
* `op`: `truthy`, `falsy`, `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `in` (`value` is a list).
* `hyst`: for `lt`/`gt`, the value must recover by this much before the alarm clears.
* `delay`: seconds the condition must hold before the alarm is raised.
* `sev`: `critical`, `warning` or `info`.
* `text`: `{path}` placeholders are filled from the element (or the state).

### `widgets` (generic page)

| `w` | Fields |
|---|---|
| `status` | `label`, `path`, `ok` (expected value, default `true`), `ok_text`, `bad_text`, `bad_text_path` |
| `stat` | `label`, `path`, `unit`, `scale`, `digits` |
| `bar` | `label`, `path`, `min`, `max`, `unit`, `scale` |
| `kv` | `label`, `items = { { label, path, unit, scale, digits } }` |
| `tanks` | `label`, `path` to a list of `{ tag, name, level, status, amount, cap, chem }` |
| `table` | `label`, `path`, `cols = { { key, label, kind = "text" \| "badge" \| "pct" } }`, `row_cmd = { cmd, index_arg, arg, path, values }` |
| `buttons` | `cmds = { "reset", … }` (ids from `commands`) |
| `segmented` | `label`, `path`, `cmd`, `arg`, `values` |
| `slider` | `label`, `path`, `cmd`, `arg`, `min`, `max`, `step`, `unit` |
| `log` | `label`, `path` |

## Writing your own device

```lua
local weblink = require("weblink")
local pumps_on = false
local web = weblink.new{
  cfg = { enabled = true, url = "wss://hmi.example.com/ws/plc", token = "atj_…" },  -- or use `webcfg`
  role = "pump-station", name = "Pump station",
  schema = {
    title = "Pump station", icon = "droplet",
    metrics = { flow = { label = "Flow", unit = "mB/t" } },
    commands = { { id = "pumps", label = "Pumps", role = "operator", args = { on = { t = "bool" } } } },
    widgets = { { w = "stat", label = "Flow", path = "flow", unit = "mB/t" },
                { w = "status", label = "Pumps", path = "pumps", ok_text = "Running", bad_text = "Stopped" } },
  },
  export = function() return { flow = 120, pumps = pumps_on, metrics = { flow = 120 } } end,
  command = function(cmd, args) if cmd == "pumps" then pumps_on = args.on; return true, "ok" end end,
}
local timer = os.startTimer(1)
while true do
  local ev, a, b, c = os.pullEventRaw()
  if ev == "terminate" then break
  elseif ev == "timer" and a == timer then web.tick(os.clock()); timer = os.startTimer(1)
  elseif ev:sub(1, 10) == "websocket_" then web.on_event(ev, a, b, c) end
end
```

Start it, approve it on the Devices page, done: it gets a page built from its widgets, its metrics
in the history charts and its alarms in the alarm list.

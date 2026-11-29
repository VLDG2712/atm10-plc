# PLC ⇄ web server ⇄ browser protocol (v1)

All messages are JSON over websockets.

```
[CC PLC] ──ws /ws/plc  (Authorization: Bearer PLC_TOKEN)──► [server] ◄──ws /ws/ui (session cookie)── [browser]
```

## PLC → server
`state` — sent every second:
```json
{ "type": "state", "v": 1,
  "plc":  { "fault": false, "fault_text": "", "estop_ok": true, "remote": true,
            "scan_ms": 0.4, "scan_max": 1.2, "msgs": 1234, "uptime": 3600, "channel": 4200,
            "hh": 0.98, "stale_s": 5 },
  "tanks":    [ { "tag": "H2", "name": "Hydrogen", "status": "OK|LOST|FAULT|NONE",
                  "level": 0.42, "amount": 5.3e8, "cap": 1.28e9, "chem": "mekanism:hydrogen", "age": 0.4 } ],
  "machines": [ { "name": "Separator water", "mode": "AUTO|OFF|HAND", "state": "RUN|STOP|BLOCKED|OFF",
                  "why": "filling", "out": true, "low": 0.3, "high": 0.9, "tags": ["H2","O2"] } ],
  "log": [ "  123.4  Separator water: START" ] }
```
`ack` — answer to a command: `{ "type": "ack", "id": 7, "ok": true, "msg": "mode AUTO -> OFF" }`

## server → PLC
`cmd`: `{ "type": "cmd", "id": 7, "cmd": "set_mode", "machine": 1, "mode": "OFF", "user": "web" }`
`cmd`: `reset`, `all_off` (no extra fields). The PLC refuses everything when REMOTE CONTROL is disabled
on its SETTINGS page, and E-stop rules still apply (reset only works with the lever back on).

## server → browser
- `snapshot` / `state`: the PLC state above plus `"plc_online": bool, "last_seen": seconds`
- `ack`: forwarded from the PLC (only to the browser that sent the command)
- `audit`: list of recent web commands (who, when, what, result)

## browser → server
`{ "type": "cmd", "cmd": "set_mode", "machine": 1, "mode": "HAND" }`, `{ "cmd": "reset" }`, `{ "cmd": "all_off" }`

## Offline detection
No `state` for 10 s → server marks the PLC offline (server stopped, chunk unloaded, computer off)
and the page greys out all values and disables the buttons.

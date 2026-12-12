# ccsim: the PLCs without Minecraft

Runs the real `chem-plc`, `fusion-plc`, `celestial` and `item-farm` programs, unmodified, outside the game and
connects them to the webapp exactly like in the world. It's the end-to-end test of the web link and a
live plant to develop the webapp against.

```bash
pip install lupa websockets          # also in webapp/backend/requirements-dev.txt
python3 tools/ccsim/ccsim.py --url ws://127.0.0.1:8080/ws/plc --key atj_...   # the join key
```

The three computers show up under **Waiting for approval**. Approve them and they behave like the
real ones: machines start and stop on tank levels, the reactor charges, fires and ignites, the
celestial station skips the night when the fusion PLC asks, and commands from the web get the PLC's
own answers.

## How it works

- `ccenv.lua` emulates the parts of CraftOS the programs use (events and timers, `term`, `fs` in a
  per-computer folder, `textutils` with CC's JSON quirks, `peripheral`, `redstone`, `parallel`,
  `http.websocketAsync`, `require`, `shell.run`, `os.reboot`). Programs run in
  [lupa](https://github.com/scoder/lupa)'s Lua 5.2, like CC:Tweaked's Cobalt VM.
- `ccsim.py` installs each role's files from `manifest.lua` (like `install <role>`), writes the web
  link settings, and simulates the world: tanks filled by machines on redstone relays and drained by
  the base, the tank transmitters on channel 4200, the PLC link on 4201, a fusion reactor with laser,
  plasma and case temperatures, power storage, and the game clock.
- The websockets are real, so the server can't tell the difference.

## Options

| Option | |
|---|---|
| `--url` | the webapp's device socket (`ws://…/ws/plc` or `wss://…`) |
| `--key` | join key (`atj_…`) or a device token for every computer |
| `--roles` | which computers to run, default `chem-plc,fusion-plc,celestial,item-farm` |
| `--state-dir` | where each computer keeps its files, like a world save (default `.ccsim/` in the repo) |
| `--fresh` | wipe those files first (the computers ask to join again) |
| `--seconds` | stop after this long |
| `--day-minutes` | real minutes per game day (default 8; Minecraft's is 20) |
| `--sha` | commit to report as installed |
| `--screens` | print the computers' terminal screens every N seconds |
| `--quiet` | less output |

Approved computers keep their token in `--state-dir`, so they stay approved across runs.

Limits: monitors are not drawn (the HMI code runs, its output is discarded), there is no redstone
from outside except the relays the PLCs drive, and the physics are simple on purpose.

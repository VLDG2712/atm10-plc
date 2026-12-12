# Chemical plant PLC (`chem-plc`)

The central controller. It listens to the tank transmitters, decides per machine whether it may
run, switches the machines through Redstone Relays and shows everything on a monitor HMI.

## Install

1. Run `install chem-plc` on a computer (see the [main README](../../README.md)).
   Label it, e.g. `label set CHEM_PLC`.
2. **Ender modem** on the computer (tank data + PLC link).
3. **Wired modem network** to one **Redstone Relay** per machine. Right-click every modem (it turns red).
4. **Monitor**: 4 wide × 5+ tall (text scale 0.5), e.g. next to your cc-mek-scada monitors.
5. Optional: **E-stop lever** on the left side (redstone ON = stop) and a **reset button** on the right.
6. Edit `config.lua`, then reboot.

## `config.lua`

The only file to edit:

- `channel`: tank data channel (4200, the same as every tank transmitter)
- `tanks`: display order and tags (must match `CFG.tag` on each transmitter)
- `producers`: one entry per machine (or group of machines on one redstone line): the relay and
  side in `out`, the tank(s) it fills in `tags`, the input tanks it `needs`, and its `low`/`high`
  START/STOP levels. Set each Mekanism machine's Redstone Control to **High**.
- `estop_side`, `estop_trip_on`, `reset_side`
- `theme`: `smooth_stone` or `deepslate` (use the same as your cc-mek-scada coordinator)
- `web`: link to the optional [webapp](../../webapp/README.md) (off by default). Easiest: run
  `webcfg <url> <join key>` on the computer and approve it in the webapp. `update_refs` lists the
  branches/tags the webapp may install from. The classic [web HMI](../../web-hmi/README.md) still
  works with its `PLC_TOKEN`.
- `link`: PLC-to-PLC link to the [fusion PLC](../fusion-plc/README.md)

## HMI pages

- **OVERVIEW**: tank bars (%, amount, signal OK / LOST / FAULT / NO SIG), machines with state
  RUN / STOP / BLOCKED / OFF, mode buttons **AUTO / OFF / HAND**, reason, RESET and ALL OFF.
- **DEBUG**: per tank: level, amount, capacity, age, seq, message count, distance, status. Per
  machine: mode, request, output, output device (MISSING if the relay isn't found), reason. Also
  scan time, message counters, unknown tags, web link status and an event log.
- **SETTINGS**: START/STOP % per machine, HAND overflow limit, signal timeout, theme, web remote
  CONTROL / VIEW ONLY. APPLY + SAVE / UNDO CHANGES / CONFIG DEFAULTS. Changes made from the webapp
  show up here right away (unapplied edits on this page are replaced by them).
- **W key** on the computer toggles web remote CONTROL / VIEW ONLY too.

Modes are saved to `/plc_modes.db` and settings to `/plc_settings.db`, so both survive restarts.
Delete `/plc_settings.db` to fall back to the `config.lua` values.

## Behaviour

- **AUTO**: start when any of its tanks is below `low`, stop when all are above `high`
  (hysteresis), and only if every `needs` tank has signal and enough level.
- **Item interlock** (optional, `items = { S = 16 }` on a producer): with the
  [item farm PLC](../item-farm/README.md) on the link, the machine stops when that item's stock in
  the ME system drops below 16 and waits until it is back at the farm's keep target. Applies in
  HAND too. `items_failsafe` decides what happens without a reading.
- **HAND**: run regardless of level (interlocks still apply), but stop at 98 % (`hh`) to prevent
  overflow.
- **OFF**: never runs.
- A tank that's silent for more than 5 s is **SIGNAL LOST**, and its machines stop (fail safe).
- **E-stop** lever ON (redstone signal) → FAULT latched, all machines stop. RESET (button or HMI)
  only works with the lever back OFF. `estop_trip_on = false` makes it fail-safe instead
  (signal lost = stop).
- **Ctrl+T** on the PLC computer turns all outputs off before it exits.

## Files

| File | What |
|---|---|
| `plc.lua` | Main loop: scan cycle, modem/redstone events, outputs |
| `engine.lua` | Control logic: modes, interlocks, signal supervision, saved settings |
| `hmi.lua` | Monitor HMI (cc-mek-scada graphics framework) |
| `webschema.lua` | What the PLC tells the webapp about itself: values, commands, alarm rules, widgets |
| `config.lua` | Your settings |
| `startup.lua` | Runs `plc` on boot |

It also uses `plclink.lua`, `weblink.lua`, `webcfg.lua` and the cc-mek-scada framework from
[`lib/`](../../lib/), which the installer puts in the computer's root.

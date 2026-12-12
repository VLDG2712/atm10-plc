# Celestial computer (night skip)

A small remote station on the PLC link. At dusk the fusion PLC asks it for a sunrise and it pulses a
Redstone Relay into the **Draconic Evolution Celestial Manipulator**, so the Solar Neutron Activators
keep running.

## Install
1. Computer + **ender modem** + **wired modem** to a **Redstone Relay** that touches the manipulator.
2. Run `install celestial` on it (see the main README). Label it (`label set CELESTIAL`).
3. Edit `config.lua`: `relay = "redstone_relay_N"` (your relay's name) and `side` (the relay face
   pointing at the manipulator, or `"all"`). Upgrading from the version that had these settings at
   the top of `celestial.lua`: the installer keeps the old file in `/.backup/`, and the station uses
   its relay and side until you copy them into `config.lua` (it says so in its log).
4. Set the manipulator's GUI to the sunrise/day mode, and make sure it has power.
5. Reboot. The screen shows game time, link status and pulses.

## How it works
- The fusion PLC's link data carries `sun = { want, id }`. It is repeated every second, so a lost
  message changes nothing. A **new id** means "one more pulse".
- This computer pulses once per id, remembers the last id in `/celestial_state.db` (a reboot never
  repeats an old pulse) and reports `ack = id` back.
- Interlocks: it only pulses when it is night on its own clock too, and never twice within 20 s.
- If it is still night 30 s after a pulse, the fusion PLC shows "pulsed but still night -
  manipulator power/mode?" and asks again with a new id.

Fusion PLC side: `celestial = {...}` in `computers/fusion-plc/config.lua` (`enabled = false` turns it off).

## Webapp

With `webcfg <url> <join key>` (or `web = {...}` in `config.lua`) the station joins the
[webapp](../../webapp/README.md): game time, pulses, link and relay status, and a manual sunrise
button (refused unless it is night here too). **W** on the computer turns web commands off.

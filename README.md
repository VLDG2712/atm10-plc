# atm10-plc

Industrial-style process control for a modded Minecraft base (All the Mods 10), built with
**CC:Tweaked** computers and **Mekanism**. Tank level transmitters report to a chemical-plant PLC,
which runs the producing machines, feeds a fusion-reactor PLC and shows everything on an HMI styled
like [cc-mek-scada](https://github.com/MikaylaFischler/cc-mek-scada). An optional web HMI lets you
watch and control the plant from a browser when you're not in the game.

```
[Dynamic Tank]─valve─wired modem─[tank-tx] ))) ender modem, ch 4200 )))─────────┬────────────────┐
   (one per chemical: H2 O2 CL2 NA HCL H2SO4 HF UF6 D2 T2)                     ▼                ▼
                                                                         [chem-plc]  ◄─ch 4201─►  [fusion-plc] ──► Fusion Reactor
                         1 Redstone Relay per machine ◄── wired modem ──┤     │                        │
                         monitor = HMI, E-stop lever, reset button ─────┘     │                   ch 4201
                                                                              │                        ▼
                                               outbound websocket (optional)  ▼                  [celestial] ──► Celestial Manipulator
                                                                          [web-hmi] ◄── browser / phone
```

## Repository layout

| Path | What |
|---|---|
| [`computers/chem-plc/`](computers/chem-plc/) | Chemical plant PLC: scan cycle, AUTO/OFF/HAND per machine, interlocks, E-stop, HMI |
| [`computers/fusion-plc/`](computers/fusion-plc/) | Fusion reactor PLC: laser ignition sequence, injection rate control, fuel protection |
| [`computers/tank-tx/`](computers/tank-tx/) | Level transmitter for one Dynamic Tank (one computer per tank) |
| [`computers/celestial/`](computers/celestial/) | Night-skip station: pulses a Draconic Celestial Manipulator on request |
| [`lib/`](lib/) | Shared code: `plclink.lua` (PLC-to-PLC link) and the vendored cc-mek-scada UI framework |
| [`web-hmi/`](web-hmi/) | Optional browser HMI: FastAPI server in Docker, the PLC connects out to it |
| [`install.lua`](install.lua) | In-game installer/updater, driven by [`manifest.lua`](manifest.lua) |
| [`tools/manifest.py`](tools/manifest.py) | Regenerates `manifest.lua`; bundles a role for copying into the world folder |
| [`docs/`](docs/) | Control room layout plan |
| [`extras/`](extras/) | Unrelated CC scripts (lectern-finding turtle) |
| [`archive/`](archive/) | First single-file version of the chem PLC, kept for reference |

## Installing on a computer

Each in-game computer runs one **role**: `chem-plc`, `fusion-plc`, `tank-tx`, `celestial` or
`lectern-turtle`.

### Option A: in-game installer (needs the HTTP API, on by default)

```
wget https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/install.lua install
install                  -- lists the roles
install chem-plc         -- installs that role to the computer's root
```

Run `install <role>` again later to update. Config files (`config.lua`, and the settings blocks at
the top of `tank-tx/startup.lua` and `celestial.lua`) are only written if they don't exist yet, so
your settings survive updates. `--force` overwrites them too, and `--ref <branch|tag>` installs
another version.

### Option B: copy into the world folder (server access, no HTTP)

```bash
python3 tools/manifest.py bundle chem-plc               # -> dist/chem-plc/
python3 tools/manifest.py bundle chem-plc --no-config   # update: leaves config files out
```

Copy the contents of `dist/<role>/` into `<world>/computercraft/computer/<ID>/` (find the ID with
`id` on the computer), then reboot it.

Then follow the role's README for wiring and configuration. Start with
[tank-tx](computers/tank-tx/README.md) and [chem-plc](computers/chem-plc/README.md).

## Channels

| Channel | Used for |
|---|---|
| 4200 | Tank transmitters → chem PLC and fusion PLC |
| 4201 | PLC link: chem PLC ⇄ fusion PLC ⇄ celestial station (cyclic status + watchdog) |

Keep them away from cc-mek-scada's channels if you run both.

## Development

After adding, removing or renaming a file that a role needs, run:

```bash
python3 tools/manifest.py gen
```

and commit the updated `manifest.lua` with the change, since the in-game installer reads it from GitHub.

## Credits

- `lib/cc-mek-scada/` is the `graphics/` and `scada-common/` code from
  [cc-mek-scada](https://github.com/MikaylaFischler/cc-mek-scada) by Mikayla Fischler (commit
  `ef944d4`, unmodified), under the MIT License. See [`lib/cc-mek-scada/LICENSE`](lib/cc-mek-scada/LICENSE).
- The HMI look follows cc-mek-scada's themes so it sits nicely next to a cc-mek-scada coordinator.

## License

[MIT](LICENSE), except the vendored code in `lib/cc-mek-scada/`, which keeps its own MIT license
and copyright.

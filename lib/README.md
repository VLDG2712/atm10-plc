# lib

Code shared between computers. The installer copies it to the computer's root, so it's loaded with
plain `require("plclink")`, `require("graphics.core")` and so on.

| Path | Used by | What |
|---|---|---|
| `plclink.lua` | chem-plc, fusion-plc, celestial | PLC-to-PLC link: cyclic status broadcast on ch 4201 with a per-peer watchdog |
| `weblink.lua` | chem-plc, fusion-plc, celestial | Web link to the [webapp](../webapp/README.md): join and approval, state, commands with acks, identify, reboot, remote update ([protocol](../webapp/PROTOCOL.md)) |
| `webcfg.lua` | chem-plc, fusion-plc, celestial | `webcfg` command: set up the web link without editing `config.lua` |
| `cc-mek-scada/graphics/` | chem-plc, fusion-plc | UI framework (elements, themes, events) |
| `cc-mek-scada/scada-common/` | chem-plc, fusion-plc | Helpers the framework needs (`util`, `log`, `tcd`, `types`, `constants`) |

## Third-party code

`cc-mek-scada/` is vendored, **unmodified**, from
[MikaylaFischler/cc-mek-scada](https://github.com/MikaylaFischler/cc-mek-scada) at commit `ef944d4`.
Copyright Mikayla Fischler, MIT License: see [`cc-mek-scada/LICENSE`](cc-mek-scada/LICENSE).
Don't edit these files. Update them by copying a newer upstream commit and noting it here.

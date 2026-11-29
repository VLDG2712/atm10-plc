# Tank level transmitter (`tank-tx`)

One computer per Mekanism Dynamic Tank. It reads the tank's level and broadcasts it every second,
like a 4–20 mA level transmitter, and shows a local status screen.

## Install

1. Run `install tank-tx` on a computer (see the [main README](../../README.md)).
2. **Wired modem** on the tank's **Dynamic Valve** (right-click the modem: it turns red) and an
   **ender modem** on the computer.
3. Edit the `CFG` block at the top of `startup.lua`:
   - `tag`: unique tank name, matching the PLC's `config.lua` (e.g. `"HCL"`, `"D2"`)
   - `kind`: `"chemical"` for gases and acids, `"fluid"` for real fluids (water, brine, sodium…)
   - `tank`: exact peripheral name, only needed if more than one tank is on the network
4. Label the computer (`label set HCL_TX`) and reboot.

`startup.lua` counts as a config file: `install tank-tx` won't overwrite it once it exists. Use
`install tank-tx --force` to get a newer version, then set `CFG` again.

## Screen and controls

The screen shows a level bar and the last report. On an advanced computer you can click the
buttons; on any computer the keys work:

| Key | Action |
|---|---|
| `P` | Pause / resume TX (test how the PLC handles a lost signal) |
| `D` | Debug view: last message and log |
| `Q` / Ctrl+T | Exit. Transmitting stops, so the PLC shows SIGNAL LOST after 5 s |

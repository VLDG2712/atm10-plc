# Fusion PLC

A separate computer that starts and runs the Mekanism fusion reactor. It talks to the
chemical PLC over an ender-modem link, PROFINET-style: each PLC broadcasts a small
status block every second, and a partner that stays silent for 5 s shows as LINK LOST.

```
tank TX (D2, T2) ))) ch 4200 )))──────────────┬──────────► Chemical PLC (makes the fuel)
                                              │                 ▲
                                              ▼                 │ ch 4201: status every 1 s + watchdog
                                         Fusion PLC ◄───────────┘
                     wired modem ──┬── Fusion Reactor Logic Adapter
                                   ├── Induction Port (power storage, optional)
                                   ├── Laser Amplifier (charge reading, optional)
                                   └── Redstone Relay → fires the laser (optional)
```

## Install

1. Install with `install fusion-plc` (see the main README) on a new
   computer, label it (`label set FUSION_PLC`), reboot.
2. Put **one wired network** on that computer: wired modem on the reactor's **Logic Adapter**, and if
   you have them, the **Induction Port** of your power storage, the **Laser Amplifier** and a
   **Redstone Relay** next to the amplifier. Right-click every modem (it turns red).
3. Put an **ender modem** on the computer (tank data + PLC link) and a **monitor**:
   4 wide x 4 tall minimum, 6 x 4 recommended.
4. Optional: put an **E-stop lever** on the left side (redstone ON = stop, like the chem PLC).
5. Put tank transmitters (the normal `install tank-tx`) on the **deuterium** and **tritium**
   tanks with `CFG.tag = "D2"` / `"T2"` and `CFG.kind = "chemical"`.

## Laser: two ways to fire

| `laser.relay` in config.lua | How it fires | Amplifier setting |
|---|---|---|
| a relay name | The PLC switches the relay on during FIRING | Redstone control **High**, so it only fires with a signal |
| `nil` | The amplifier fires by itself once charged | Set its min threshold in its GUI; the PLC just waits for the plasma to heat up |

The amplifier fires on redstone (redstone control, delay 0 - like a button), so the relay mode is
the normal one: the relay stays on during FIRING and switches off as soon as the plasma is hot
enough or the reactor ignites.

**Hohlraum:** the PLC can't see whether the controller holds a **charged Hohlraum**. Put one in
before pressing START. Without it you get FAULT "no ignition" 15 s after the plasma is hot.

## Using it

| HMI | What it does |
|---|---|
| **START** | OFF → CHARGING (waits for 95 % laser charge, if readable) → FIRING (sets the minimum injection rate, fires the laser) → IGNITING → RUNNING |
| **STOP** | Injection rate 0, so the reaction stops. Restarting needs a **new charged Hohlraum**. |
| **RESET** | Clears a FAULT (refused while the E-stop is active) |
| **AUTO** | Injection follows power storage: ≤ 20 % → max rate, ≥ 90 % → minimum rate, linear in between |
| **HAND** | Fixed rate from the spinbox (even numbers 2–98) |

The rate always moves in steps of 2 every 2 s (`rate.ramp_step`, `ramp_s`) and stays between the
reactor's own minimum rate (`getMinInjectionRate`) and `rate.max`.

**Protections** (they override AUTO and HAND):
- D2 or T2 below 10 %, signal lost or TX fault → **minimum rate**, so the fuel lasts longer and
  the reaction keeps burning (a restart costs a Hohlraum).
- Optional: `case_limit_k` (Kelvin) steps the rate down above that case temperature. Off by default:
  Mekanism's "max" temperatures are where the reactor settles at the current rate, not limits,
  and a fusion reactor can't melt down.
- **E-stop** → injection 0, the reaction stops, FAULT latched.
- Reaction goes out while RUNNING → FAULT "reaction stopped unexpectedly (fuel?)".
- Logic adapter missing or reactor not formed → FAULT.
- Lost link to the chem PLC → warning only (CHEM LINK LED red). The reactor keeps running on the
  fuel in the tanks.

**Ctrl+T** on the fusion computer turns the laser relay off and leaves the reactor burning at its
last rate. A Mekanism fusion reactor can't melt down, so that's safe.

## Chemical PLC side

The chemical PLC got:
- `plclink.lua` (same file as here) and `link = {...}` in its `config.lua`
- D2 + T2 tanks and two fuel lines: **Sep. heavy water** (heavy water → deuterium, relay 6) and
  **Neutron activator** (lithium → tritium, relay 7). Change the relay names to yours.
  - The heavy-water separator also makes oxygen: send it to the O2 tank or set its output to dump.
  - Check in the Solar Neutron Activator's GUI that it has redstone control. If it doesn't, leave it
    running and set that line to OFF so the PLC doesn't show it as switched.
- A **FUSION** LED on the overview and a link line on the DEBUG page.

Both PLCs must use the same `link.channel` (4201).

## Webapp

Run `webcfg <url> <join key>` on the computer (or set `web = {...}` in `config.lua`) and approve it
in the [webapp](../../webapp/README.md). From the web you get the start sequence, START/STOP, RESET,
AUTO/HAND and the HAND rate, temperatures, fuel, power and the night-skip link, with the same
interlocks as the HMI. **W** on the computer turns web commands off (view only) and back on.

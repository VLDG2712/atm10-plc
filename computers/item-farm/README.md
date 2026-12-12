# Item farm PLC (AE2 stock keeper)

Keeps the solid inputs of the chemical plant in stock: **sulfur** (Chemical Oxidizer → sulfuric
line), **fluorite** (Dissolution Chamber → HF) and **uranium** (Enrichment Chamber → yellowcake →
Oxidizer → uranium oxide for UF6). Mystical Agriculture crops grow the essence, an
**Advanced Peripherals ME Bridge** lets this computer see the AE2 network, and when an item runs
low the PLC asks AE2 to autocraft it from essence. Optionally it also switches each crop's harvester.

```
[MA crops] ─harvester─► essence ─► [ME system] ◄── ME Bridge ── [item-farm PLC] ──► webapp
                                     │ AE2 pattern: essence -> item          │
                                     ▼                                       └─ Redstone Relay ─► harvester (optional)
                              sulfur / fluorite / uranium ──► chem plant machines
```

## Install
1. Computer next to an **ME Bridge** (or a wired modem on both). The bridge uses one AE2 channel and
   needs to be on the powered network.
2. `install item-farm` on it (see the main README) and label it (`label set ITEM_FARM`).
3. In AE2, give every item a **crafting pattern** (essence → item) and a crafting CPU. The PLC
   asks for jobs; AE2 does the crafting.
4. Check the item IDs: `mefind sulfur`, `mefind fluorite`, `mefind uranium`, `mefind essence`
   list what the ME system holds (`C` = AE2 has a pattern). Put the right IDs in `config.lua`.
   The defaults are guesses for ATM10.
5. Set `target` (how many to keep), `low` (start crafting below) and `batch` (max per job) per item,
   or change them later from the webapp.
6. Reboot. The screen shows the ME status and every item's stock and state.

## How it works
- Every second it reads the stock, the essence, and whether AE2 is already crafting the item.
- **AUTO**: when the stock falls below `low`, it asks AE2 for `min(batch, target - stock)` and keeps
  asking (one job at a time) until the stock reaches `target`. **OFF**: hands off.
- A refused request (no pattern, missing essence, no free CPU) shows as **BLOCKED** with AE2's
  reason and is retried after `retry_s`.
- Harvester (optional, `farm = { relay = ..., side = "all", stop_at = 4096 }`): ON while the item
  is AUTO and its essence is below `stop_at`, restarting below 90 % of it. Without `stop_at` it runs
  while the item is short. Without `farm` the harvester just runs on its own, which is fine for
  most MA farms.
- ME Bridge calls run in their own coroutine, so the PLC never misses web or timer events.
- Settings changed from the web are saved in `/farm_state.db` and survive reboots and updates.

ME Bridge versions: the 1.21.1 builds (peripheral `me_bridge`) and older ones (`meBridge`) both
work. Stock is read from `count` or `amount`, and `isItemCrafting`/`isCrafting` are both tried.
If the bridge can't tell whether a job is running, the PLC waits `retry_s` between requests instead
of `gap_s`, so jobs don't pile up.

## Chem plant interlock
With an **ender modem** on this computer it joins the PLC link (channel 4201) as `FARM` and sends
every item's stock each second. In the chem PLC's `config.lua`, a producer with
`items = { S = 16 }` stops when fewer than 16 sulfur are left and waits (BLOCKED, "waiting for
Sulfur: 120/512") until the stock is back at this farm's keep target, so AE2 can build a buffer
instead of feeding every crafted item straight into the machine. `{ S = { min = 16, resume = 300 } }`
sets the resume level yourself. If the chem PLC hears nothing from the farm (link lost, ME offline),
`items_failsafe = "run"` (default) ignores the interlock, `"stop"` blocks those machines.

## Webapp
With `webcfg <url> <join key>` it joins the [webapp](../../webapp/README.md) and gets the **Item
farm** page: stock bars with the start and keep marks, essence, harvester state, AUTO/OFF per item,
editable levels, a one-off **Craft** button and **All off**. Alarms: ME system offline, an item
BLOCKED for a minute, an item at zero, a missing harvester relay. History records stock, essence,
jobs and harvesters. **W** on the computer turns web commands off.

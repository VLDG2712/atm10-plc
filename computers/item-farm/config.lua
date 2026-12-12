-- config.lua — item farm PLC settings (edit this file, not the others)
-- Keeps a stock of items in the AE2 network by asking AE2 to autocraft them from Mystical
-- Agriculture essence, and (optionally) switches each crop's harvester on and off.
-- Item IDs differ between packs: run `mefind <word>` on this computer to list what the ME system
-- really holds (e.g. `mefind sulfur`) and copy the IDs in here.
return {
  scan    = 1,       -- PLC scan period (s)
  me      = nil,     -- ME Bridge peripheral name, nil = find it ("me_bridge" on 1.21.1, "meBridge" before)
  cpu     = nil,     -- AE2 crafting CPU name to use, nil = any free CPU
  retry_s = 30,      -- after a refused crafting request, wait this long before asking again
  gap_s   = 5,       -- after a request, give AE2 this long to show the job before asking again
  monitor = nil,     -- not used yet (status is on the computer screen and in the webapp)

  -- PLC link (needs an ender/wireless modem): publishes the stock so the chem PLC can hold machines
  -- whose input item ran out (`items = {...}` on its producers). Same channel as the other PLCs.
  name = "FARM",
  link = { enabled = true, channel = 4201, period = 1, timeout = 5 },

  -- web link to the webapp (webapp/README.md). Or run: webcfg <url> <join-key>
  web = {
    enabled        = false,
    url            = "wss://hmi.example.com/ws/plc",
    token          = "CHANGE_ME",    -- the webapp's join key (atj_...) or a device token (atd_...)
    remote_control = true,           -- false = the web can only watch (toggle with the W key on this computer)
    period         = 2,
    retry_s        = 10,
    update_refs    = { "main" },
  },

  -- items to keep in stock. AUTO crafts when the stock falls below `low` until it reaches `target`,
  -- at most `batch` per crafting job. AE2 needs a pattern for each (essence -> item).
  --   tag     : short name used in the webapp and history (letters/digits)
  --   item    : registry ID of the item to keep in stock
  --   essence : registry ID of the essence it is crafted from (shown as the farm's buffer), or nil
  --   farm    : optional harvester switch: { relay = "redstone_relay_N", side = "all", stop_at = 4096 }
  --             ON while AUTO and essence < stop_at (restarts below 90 % of it); nil = farm runs on its own
  --             Wire it so redstone ON = harvester runs (e.g. a machine with redstone control "High").
  -- Default IDs are guesses for ATM10: check them with `mefind`.
  items = {
    { tag = "S",  name = "Sulfur",   item = "mekanism:dust_sulfur",
      essence = "mysticalagriculture:sulfur_essence",   target = 512, low = 384, batch = 64, farm = nil },
    { tag = "F",  name = "Fluorite", item = "mekanism:fluorite_gem",
      essence = "mysticalagriculture:fluorite_essence", target = 512, low = 384, batch = 64, farm = nil },
    { tag = "U",  name = "Uranium",  item = "alltheores:uranium_ingot",
      essence = "mysticalagriculture:uranium_essence",  target = 256, low = 192, batch = 32, farm = nil },
  },
}

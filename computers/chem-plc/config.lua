-- config.lua — chemical plant PLC settings (edit this file, not the others)
return {
  channel    = 4200,     -- same channel as every tank transmitter (computers/tank-tx)
  scan       = 0.5,      -- PLC scan period (s)
  stale_s    = 5,        -- no report for this long = "signal lost"
  hh         = 0.98,     -- HAND mode: stop anyway above this level (overflow protection)
  estop_side = "left",   -- redstone input from the E-stop lever. nil = not used
  estop_trip_on = true,  -- true:  redstone ON  = E-STOP (lever up = stop)
                         -- false: redstone OFF = E-STOP (fail-safe: a broken wire also stops)
  reset_side = "right",  -- redstone input from reset button. nil = not used
  monitor    = nil,      -- monitor peripheral name, nil = first monitor found
  theme      = "smooth_stone", -- "smooth_stone" or "deepslate": match your cc-mek-scada coordinator

  -- web link to the webapp (webapp/README.md) or the classic web-hmi. Needs http + websockets allowed
  -- in computercraft-server.toml. Instead of editing this, you can also run: webcfg <url> <key>
  web = {
    enabled        = false,                              -- set true once the server runs
    url            = "wss://hmi.example.com/ws/plc",      -- your server; ws://IP:8080/ws/plc also works
    token          = "CHANGE_ME",  -- webapp: the join key (atj_...) or a device token (atd_...);
                                   -- classic web-hmi: PLC_TOKEN from web-hmi/.env
    remote_control = true,     -- default for the SETTINGS switch (and the W key); false = web can only view
    period         = 1,        -- seconds between state updates
    retry_s        = 10,       -- reconnect interval
    update_refs    = { "main" },  -- branches/tags the webapp may install from (remote update)
  },

  -- PLC <-> PLC link (PROFINET-style cyclic status exchange with the fusion PLC over ender modem)
  link = {
    enabled   = true,
    channel   = 4201,                 -- must match link.channel in the fusion PLC's config.lua
    period    = 1,                    -- seconds between status messages
    timeout   = 5,                    -- peer silent this long = LINK LOST
    fuel_tags = { "D2", "T2" },       -- producers filling these tanks are reported to the fusion PLC
    farm      = "FARM",               -- item farm PLC on the link (computers/item-farm), for `items` below
  },

  -- item interlock (needs the link and the item farm PLC): a producer with items = { S = 16 } stops when
  -- the farm has fewer than 16 of item S and waits until the stock is back at the farm's keep target.
  -- { S = { min = 16, resume = 300 } } sets the resume level yourself. Tags = item tags in the farm's config.
  items_failsafe = "run",   -- no reading from the farm (link lost, ME offline): "run" = ignore, "stop" = block

  -- tanks in display order (tag must match CFG.tag in that tank transmitter)
  tanks = {
    { tag = "H2",    name = "Hydrogen" },
    { tag = "O2",    name = "Oxygen" },
    { tag = "CL2",   name = "Chlorine" },
    { tag = "NA",    name = "Sodium" },
    { tag = "HCL",   name = "Hydrogen Chloride" },
    { tag = "H2SO4", name = "Sulfuric Acid" },
    { tag = "HF",    name = "Hydrofluoric Acid" },
    { tag = "UF6",   name = "Uranium Hexafluoride" },
    { tag = "D2",    name = "Deuterium" },        -- fusion fuel
    { tag = "T2",    name = "Tritium" },          -- fusion fuel
  },

  -- machines: one redstone line each (machine redstone mode: "active with signal")
  --   tags  : tank(s) it fills. AUTO starts when ANY is below low, stops when ALL are above high
  --   needs : input tanks that must have signal and be above the given level
  --   items : solid inputs from the item farm, see items_failsafe above (optional)
  --   out   : { relay = "redstone_relay_N", side = "all" }  one relay next to each machine (via wired modem)
  --           several machines on one line: relay = { "redstone_relay_1", "redstone_relay_6", "redstone_relay_7" }
  --           side = "all" powers every side of the relay; or one of top/bottom/left/right/front/back
  --           { side = "back" } without relay = this computer's own side
  --           Relay names: right-click the wired modem on the relay, chat shows "redstone_relay_N connected"
  --           Mekanism machines: set Redstone Control (button in the machine GUI) to "High".
  producers = {
    { name = "Separator water", tags = { "H2", "O2" }, low = 0.30, high = 0.90, needs = {},
      out = { relay = "redstone_relay_0", side = "all" } },
    { name = "Separator brine", tags = { "CL2", "NA" }, low = 0.30, high = 0.90, needs = {},
      out = { relay = "redstone_relay_1", side = "all" } },
    { name = "Infuser HCl",     tags = { "HCL" },      low = 0.30, high = 0.90, needs = { H2 = 0.05, CL2 = 0.05 },
      out = { relay = "redstone_relay_2", side = "all" } },
    { name = "Sulfuric line",   tags = { "H2SO4" },    low = 0.30, high = 0.90, needs = { O2 = 0.05 }, items = { S = 16 },
      out = { relay = "redstone_relay_3", side = "all" } },
    { name = "Dissolution HF",  tags = { "HF" },       low = 0.30, high = 0.90, needs = { H2SO4 = 0.20 }, items = { F = 16 },
      out = { relay = "redstone_relay_4", side = "all" } },
    { name = "Infuser UF6",     tags = { "UF6" },      low = 0.30, high = 0.90, needs = { HF = 0.05 }, items = { U = 8 },
      out = { relay = "redstone_relay_5", side = "all" } },
    -- fusion fuel (the fusion PLC reads D2/T2 directly and sees these lines over the link)
    { name = "Sep. heavy water", tags = { "D2" }, low = 0.30, high = 0.90, needs = {},
      out = { relay = "redstone_relay_6", side = "all" } },
    { name = "Neutron activator", tags = { "T2" }, low = 0.30, high = 0.90, needs = {},
      out = { relay = "redstone_relay_7", side = "all" } },
  },
}

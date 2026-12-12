-- config.lua — FUSION PLC (separate computer, linked to the chemical PLC)
return {
  name    = "FUSION",
  channel = 4200,              -- tank data channel: same as the chemical PLC (D2/T2 tank transmitters)
  link    = { channel = 4201, period = 1, timeout = 5 },   -- PLC <-> PLC link (must match the chem PLC)
  scan    = 0.5,
  stale_s = 5,                 -- tank signal older than this = LOST

  estop_side    = "right",      -- E-stop lever on this side of the computer; nil = none
  estop_trip_on = true,        -- true: redstone ON = E-STOP

  -- web link to the webapp (webapp/README.md). Or run: webcfg <url> <join-key>
  web = {
    enabled        = false,
    url            = "wss://hmi.example.com/ws/plc",
    token          = "CHANGE_ME",    -- the webapp's join key (atj_...) or a device token (atd_...)
    remote_control = true,           -- false = the web can only watch (toggle with the W key on this computer)
    period         = 1,
    retry_s        = 10,
    update_refs    = { "main" },     -- branches/tags the webapp may install from (remote update)
  },

  monitor = nil,               -- nil = first monitor found
  theme   = "deepslate",    -- or "deepslate"

  -- peripherals (nil = find automatically by type; names come from right-clicking the wired modems)
  reactor = "fusionReactorLogicAdapter_1",               -- "fusionReactorLogicAdapter_0"
  storage = "inductionPort_1",               -- induction matrix port, e.g. "inductionPort_0"; false = not used
  water_cooled = true,
  temp_unit    = "C",          -- HMI temperatures: "C", "K" or "F" (Mekanism's API gives Kelvin)

  -- laser ignition
  laser = {
    amplifier   = "laserAmplifier_1",         -- laser amplifier name (optional, only to read its charge)
    min_charge  = 0.94,        -- wait for this charge before firing (if the amplifier is readable)
    relay       = "redstone_relay_7",         -- SET THIS: relay next to the amplifier, e.g. "redstone_relay_8"
                               -- (amplifier on redstone control, delay 0 - the relay acts like your button)
    side        = "all",       -- nil relay = the amplifier fires on its own (thresholds in its GUI)
    fire_timeout = 60,         -- s to heat the plasma to ignition temperature
  },
  ignite_timeout = 15,         -- s after reaching ignition temperature before "no ignition" fault

  -- fuel: separate deuterium + tritium tanks, read from the tank transmitters
  fuel = { D = "D2", T = "T2", start_min = 0.05, low = 0.10 },

  -- injection rate (Mekanism: even numbers 0..98)
  rate = { max = 98, default = 10, ramp_step = 2, ramp_s = 2 },
  storage_band = { low = 0.20, high = 0.90 },   -- AUTO: <= low -> max rate, >= high -> minimum rate
  case_limit_k = nil,          -- optional: case temperature in Kelvin above which the rate steps down (nil = off)

  -- night skip: at dusk the fusion PLC asks the CELESTIAL computer (over the PLC link) to pulse
  -- the Draconic Evolution Celestial Manipulator, so the Solar Neutron Activators keep running
  celestial = {
    enabled = true,
    peer    = "CELESTIAL",       -- link name of the celestial computer
    dusk    = 18.0,              -- in-game hour (os.time) from which it counts as night
    dawn    = 6.0,               -- ... until this hour
    retry_s = 30,                -- still night this long after a request -> warn + ask again
  },
}

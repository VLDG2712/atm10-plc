-- config.lua — CELESTIAL station settings (edit this file, not celestial.lua)
return {
  name     = "CELESTIAL",
  link     = { channel = 4201, period = 1, timeout = 5 },   -- same as both PLCs
  master   = "FUSION",            -- only this station may ask for a sunrise
  relay    = nil,                 -- SET THIS: e.g. "redstone_relay_9"; nil = this computer's own side
  side     = "back",              -- relay/computer side facing the manipulator ("all" = every side)
  pulse_s  = 1,                   -- length of the redstone pulse
  dusk     = 18.0, dawn = 6.0,    -- own interlock: only pulse when it really is night here too
  min_gap  = 20,                  -- seconds between two pulses at most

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
}

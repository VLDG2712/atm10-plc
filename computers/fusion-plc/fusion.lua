-- fusion.lua — FUSION PLC main program (CC:Tweaked + Mekanism)
-- Wiring: wired modem to the Fusion Reactor Logic Adapter, induction port (optional), laser amplifier
--         and redstone relay (optional); ender modem for tank data + the PLC link; monitor for the HMI.
local cfg     = require("config")
local fengine = require("fengine")
local fhmi    = require("fhmi")
local plclink = require("plclink")
local weblink = require("weblink")
local webschema = require("webschema")
local core    = require("graphics.core")
local tcd     = require("scada-common.tcd")

local STATE_FILE = "/fusion_state.db"

local modem = peripheral.find("modem", function(_, m) return m.isWireless() end) or error("no ender/wireless modem")
modem.open(cfg.channel)
modem.open(cfg.link.channel)

local F = fengine.new(cfg)
F.load(STATE_FILE)
F.add_log("FUSION PLC started")
local link = plclink.new(cfg.link, cfg.name or "FUSION", F.add_log)

-- web link (webapp): always created; it stays idle unless config.lua or `webcfg` enables it
local web = weblink.new{
  cfg = cfg.web, role = "fusion-plc", name = "Fusion reactor",
  schema = function() return webschema(cfg) end,
  export = F.export,
  command = F.remote_command,
  log = F.add_log,
}

-- peripherals (re-found when something is attached/detached)
local info = { link = link, web = web }
local dev = {}
local function find(name, ptype)
  if name == false then return nil end
  if name then return peripheral.wrap(name) end
  return peripheral.find(ptype)
end
local function pname(p) return p and peripheral.getName(p) or nil end
local function find_devices()
  dev.reactor = find(cfg.reactor, "fusionReactorLogicAdapter")
  dev.storage = find(cfg.storage, "inductionPort")
  dev.laser   = find(cfg.laser.amplifier, "laserAmplifier")
  dev.relay   = cfg.laser.relay and peripheral.wrap(cfg.laser.relay) or nil
  info.reactor, info.storage, info.laser, info.relay = pname(dev.reactor), pname(dev.storage), pname(dev.laser),
    cfg.laser.relay and (dev.relay and cfg.laser.relay or (cfg.laser.relay .. " MISSING")) or "none (amplifier fires itself)"
end
find_devices()

local function call(p, m, ...)
  if not p or type(p[m]) ~= "function" then return nil end
  local ok, v = pcall(p[m], ...)
  if ok then return v end
  return nil
end

local function read_reactor()
  local r = dev.reactor
  local ignited = call(r, "isIgnited")
  if ignited == nil then return { ok = false } end         -- missing adapter or reactor not formed
  local wc = cfg.water_cooled
  return {
    ok = true, ignited = ignited,
    plasma = call(r, "getPlasmaTemperature"), case = call(r, "getCaseTemperature"),
    rate = call(r, "getInjectionRate"), min_rate = call(r, "getMinInjectionRate", wc),
    max_plasma = call(r, "getMaxPlasmaTemperature", wc), max_case = call(r, "getMaxCasingTemperature", wc),
    ign_temp = call(r, "getIgnitionTemperature", wc), prod = call(r, "getProductionRate"),
  }
end

local ALL = { "top", "bottom", "left", "right", "front", "back" }
local function set_laser(on)
  if not dev.relay then return end
  if cfg.laser.side == "all" or not cfg.laser.side then
    for _, s in ipairs(ALL) do pcall(dev.relay.setOutput, s, on) end
  else pcall(dev.relay.setOutput, cfg.laser.side, on) end
end
set_laser(false)

local last_rate = nil
local function write_rate(rate)
  if rate == nil or not dev.reactor then return end
  if rate ~= last_rate then
    local ok, err = pcall(dev.reactor.setInjectionRate, rate)
    if ok then last_rate = rate else F.add_log("setInjectionRate(" .. rate .. ") failed: " .. tostring(err)) end
  end
end

-- HMI
local ui
local function start_hmi()
  local mon = cfg.monitor and peripheral.wrap(cfg.monitor) or peripheral.find("monitor")
  if not mon then ui = nil; info.monitor = "none"; return end
  info.monitor = peripheral.getName(mon)
  local ok, res, err = pcall(fhmi.new, mon, cfg, F, info)
  if ok and res then ui = res else ui = nil; F.add_log("HMI error: " .. tostring(err or res)) end
end
core.flasher.run()
start_hmi()

local function term_status()
  term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
  if web.identifying(os.clock()) then
    term.setBackgroundColor(colors.yellow); term.setTextColor(colors.black); term.clearLine()
    print(" >>> IDENTIFY - this computer was picked in the webapp <<<")
    term.setBackgroundColor(colors.black)
  end
  term.setTextColor(colors.cyan); print("FUSION PLC   Ctrl+T to stop (reactor keeps its last rate)")
  term.setTextColor(F.fault and colors.red or colors.lime); print(F.state .. (F.fault and ("  " .. F.fault_text) or ""))
  term.setTextColor(colors.white)
  print(("rate %d -> %d   %s"):format(F.rate or 0, F.target or 0, F.why or ""))
  print(("reactor %s  storage %s  CHEM link %s"):format(info.reactor or "MISSING", info.storage or "-",
    F.chem_ok and "OK" or "LOST"))
  term.setTextColor(web.mode == "online" and colors.lime or colors.lightGray)
  print(web.status() .. "   [W] web control " .. (web.remote() and "ON" or "OFF"))
  print("")
  term.setTextColor(colors.lightGray)
  for k = 1, 6 do if F.log[k] then print(F.log[k]) end end
end

-- Mekanism peripheral calls run on the server main thread: while the computer waits for one,
-- every other event (modem messages!) would be thrown away. So all reactor I/O runs in its own
-- coroutine (io_loop) and the main loop only ever waits in os.pullEventRaw(), where nothing is lost.
local IN  = { reactor = { ok = false } }    -- latest readings, written by io_loop
local OUT = { rate = nil, laser = false }    -- commands from the scan, applied by io_loop
local function io_loop()
  while true do
    local ok, err = pcall(function()
      IN.reactor = read_reactor()
      IN.storage = call(dev.storage, "getEnergyFilledPercentage")
      IN.laser   = call(dev.laser, "getEnergyFilledPercentage")
      write_rate(OUT.rate)
      set_laser(OUT.laser)
    end)
    if not ok then F.add_log("I/O error: " .. tostring(err)) end
    local id = os.startTimer(0.1)                 -- like sleep(), but Ctrl+T can't crash this coroutine
    repeat local _, tid = os.pullEventRaw("timer") until tid == id
  end
end

local function main_loop()
local scan_timer = os.startTimer(cfg.scan)
local running = true
while running do
  local ev, a, b, c, d, e = os.pullEventRaw()
  if ev == "terminate" then
    running = false
  elseif ev == "modem_message" then
    if b == cfg.channel then F.on_tank(d, e)
    elseif b == cfg.link.channel then link.on_message(d, os.clock()) end
  elseif ev == "timer" then
    if a == scan_timer then
      local now = os.clock()
      local estop_ok = true
      if cfg.estop_side then
        local sig = redstone.getInput(cfg.estop_side)
        if cfg.estop_trip_on == false then estop_ok = sig else estop_ok = not sig end
      end
      local chem, chem_ok = link.peer("CHEM", now)
      if cfg.celestial and cfg.celestial.enabled then
        local cel, cel_ok = link.peer(cfg.celestial.peer, now)
        F.sun_tick(now, os.time(), cel, cel_ok)
      end
      F.scan({ now = now, estop_ok = estop_ok, reactor = IN.reactor, storage = IN.storage, laser = IN.laser,
               chem = chem, chem_ok = chem_ok })
      if F.cmd_rate ~= nil then OUT.rate = F.cmd_rate end
      OUT.laser = F.laser_fire
      link.tick(now, modem, F.link_data())
      web.tick(now)
      if F.dirty then F.save(STATE_FILE) end
      if ui then ui.update() end
      term_status()
      scan_timer = os.startTimer(cfg.scan)
    else
      tcd.handle(a)
    end
  elseif ev:sub(1, 10) == "websocket_" then
    web.on_event(ev, a, b, c)
  elseif ev == "key" and a == keys.w then
    web.toggle_remote()                                   -- local lockout for web commands
  elseif ev == "monitor_touch" then
    if ui then
      local m_e = core.events.new_mouse_event(ev, a, b, c)
      if m_e then ui.handle_mouse(m_e) end
    end
  elseif ev == "peripheral" or ev == "peripheral_detach" or ev == "monitor_resize" then
    find_devices()
    if peripheral.getType(a) == "monitor" or ev == "monitor_resize" or info.monitor == a then start_hmi() end
  end
  if web.sys_req then running = false end                 -- reboot / update from the webapp
end

end   -- main_loop

parallel.waitForAny(main_loop, io_loop)

-- Ctrl+T: stop firing the laser; the reactor keeps its current injection rate (it is not unsafe)
set_laser(false)
if F.dirty then F.save(STATE_FILE) end
if web.sys_req then weblink.perform(web, shell) end      -- installs (if asked) and reboots
web.close()
term.setBackgroundColor(colors.black); term.setTextColor(colors.white); term.clear(); term.setCursorPos(1, 1)
print("FUSION PLC stopped - laser relay OFF, reactor keeps its last injection rate. Type 'startup' to restart.")

-- plc.lua — chemical plant PLC main program (CC:Tweaked)
-- Wiring: ender modem (tank data) + wired modem (Redstone Relay outputs) + monitor (HMI)
--         E-stop lever / reset button on the sides set in config.lua
local cfg    = require("config")
local engine = require("engine")
local hmi    = require("hmi")
local core   = require("graphics.core")
local tcd    = require("scada-common.tcd")
local weblink = require("weblink")
local webschema = require("webschema")
local plclink = require("plclink")

local MODES_FILE = "/plc_modes.db"
local SETTINGS_FILE = "/plc_settings.db"

local modem = peripheral.find("modem", function(_, m) return m.isWireless() end) or error("no ender/wireless modem")
modem.open(cfg.channel)
if cfg.link and cfg.link.enabled then modem.open(cfg.link.channel) end

local E = engine.new(cfg)
E.load_modes(MODES_FILE)
E.load_settings(SETTINGS_FILE)
E.add_log("PLC started, channel " .. cfg.channel)
local link = (cfg.link and cfg.link.enabled) and plclink.new(cfg.link, "CHEM", E.add_log) or nil

-- status block for the fusion PLC: our fault state + the fuel lines
local fuel_tag = {}
for _, t in ipairs((cfg.link and cfg.link.fuel_tags) or {}) do fuel_tag[t] = true end
local function link_data()
  local fuel = {}
  for i, p in ipairs(cfg.producers) do
    for _, t in ipairs(p.tags) do
      if fuel_tag[t] then
        fuel[#fuel + 1] = { name = p.name, state = E.state[i], mode = E.modes[i], why = E.why[i] }
        break
      end
    end
  end
  return { fault = E.fault, fault_text = E.fault_text, fuel = fuel }
end

-- outputs
local info = { out_ok = {}, monitor = "-", rebuild = false, link = link }
info.save_settings = function() E.save_settings(SETTINGS_FILE) end
E.out_ok = info.out_ok
E.on_settings = info.save_settings          -- settings changed from the web: save them like the HMI does
local ALL_SIDES = { "top", "bottom", "left", "right", "front", "back" }

local function set_sides(dev, side, on)
  if side == "all" then
    for _, s in ipairs(ALL_SIDES) do dev.setOutput(s, on) end
  else
    dev.setOutput(side, on)
  end
end

-- out.relay may be one name or a list of names (several machines, one relay each)
local function relay_list(out)
  if out.relay == nil then return { false } end            -- false = this computer
  if type(out.relay) == "table" then return out.relay end
  return { out.relay }
end

local function write_outputs()
  for i, p in ipairs(cfg.producers) do
    local on = E.out[i] == true
    local all_ok = true
    for _, rname in ipairs(relay_list(p.out)) do
      local dev, name = redstone, "computer"
      if rname then dev, name = peripheral.wrap(rname), rname end
      if not dev then
        if info.out_ok[i] ~= false then E.add_log("output device " .. name .. " MISSING") end
        all_ok = false
      else
        local ok = pcall(set_sides, dev, p.out.side or "all", on)
        if not ok then
          if info.out_ok[i] ~= false then
            E.add_log(p.name .. ": bad output side '" .. tostring(p.out.side) .. "' on " .. name)
          end
          all_ok = false
        end
      end
    end
    info.out_ok[i] = all_ok   -- if one relay fails, the others still switch
  end
end
write_outputs()   -- everything off before the first scan

-- HMI
local ui
local function start_hmi()
  local mon = cfg.monitor and peripheral.wrap(cfg.monitor) or peripheral.find("monitor")
  if not mon then ui = nil; info.monitor = "none"; return end
  info.monitor = peripheral.getName(mon)
  local ok, res, err = pcall(hmi.new, mon, cfg, E, info)
  if ok and res then ui = res else ui = nil; E.add_log("HMI error: " .. tostring(err or res)) end
end
-- web link (webapp): always created; it stays idle unless config.lua or `webcfg` enables it
local web = weblink.new{
  cfg = cfg.web, role = "chem-plc", name = "Chemical plant",
  schema = function() return webschema(cfg) end,
  export = E.export,
  command = E.remote_command,
  log = E.add_log,
  -- the SETTINGS page's "Web remote" switch (and the W key) decides whether web commands are taken
  remote_get = function() return E.set.remote end,
  remote_set = function(on)
    local st = {}
    for k, v in pairs(E.set) do st[k] = v end
    st.remote = on
    if E.apply_settings(st, "W key") then E.save_settings(SETTINGS_FILE) end
  end,
}
info.web = web

core.flasher.run()
start_hmi()

-- local terminal: short status (the HMI is on the monitor)
local function term_status()
  term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
  if web.identifying(os.clock()) then
    term.setBackgroundColor(colors.yellow); term.setTextColor(colors.black); term.clearLine()
    print(" >>> IDENTIFY - this computer was picked in the webapp <<<")
    term.setBackgroundColor(colors.black)
  end
  term.setTextColor(colors.cyan); print("CHEM PLANT PLC   ch " .. cfg.channel .. "   Ctrl+T to stop")
  term.setTextColor(E.fault and colors.red or colors.lime); print(E.fault and ("FAULT: " .. E.fault_text) or "SYSTEM OK")
  term.setTextColor(colors.white)
  print(("monitor: %s   scan %.1f ms   msgs %d"):format(info.monitor, E.stats.scan_ms, E.stats.msgs))
  term.setTextColor(web.mode == "online" and colors.lime or colors.lightGray)
  print(web.status() .. "   [W] web control " .. (E.set.remote and "ON" or "OFF"))
  term.setTextColor(colors.white)
  print("")
  for i, p in ipairs(cfg.producers) do
    print(("%-16s %-4s %-7s %s"):format(p.name, E.modes[i], E.state[i] or "-", E.why[i] or ""))
  end
  print("")
  term.setTextColor(colors.lightGray)
  for k = 1, 5 do if E.log[k] then print(E.log[k]) end end
end

-- main loop: scan on a timer, handle radio + touch in between (sleep() would drop events)
local scan_timer = os.startTimer(cfg.scan)
local running = true
while running do
  local ev, a, b, c, d, e = os.pullEventRaw()
  if ev == "terminate" then
    running = false
  elseif ev == "modem_message" then
    if b == cfg.channel then E.on_message(d, e)               -- side, channel, reply, message, distance
    elseif link and b == cfg.link.channel then link.on_message(d, os.clock()) end
  elseif ev == "timer" then
    if a == scan_timer then
      local estop_ok = true
      if cfg.estop_side then
        local sig = redstone.getInput(cfg.estop_side)
        if cfg.estop_trip_on == false then estop_ok = sig else estop_ok = not sig end
      end
      local reset_in = cfg.reset_side ~= nil and redstone.getInput(cfg.reset_side)
      if link and E.uses_items then E.farm, E.farm_ok = link.peer(cfg.link.farm or "FARM", os.clock()) end
      E.scan(os.clock(), estop_ok, reset_in)
      write_outputs()
      if link then
        link.tick(os.clock(), modem, link_data())
        E.fusion, E.fusion_ok = link.peer("FUSION", os.clock())
      end
      if E.modes_dirty then E.save_modes(MODES_FILE) end
      web.tick(os.clock())
      if ui then ui.update() end
      term_status()
      scan_timer = os.startTimer(cfg.scan)
    else
      tcd.handle(a)                                           -- framework timers (flashing, buttons)
    end
  elseif ev:sub(1, 10) == "websocket_" then
    web.on_event(ev, a, b, c)
  elseif ev == "key" and a == keys.w then
    web.toggle_remote()                                       -- local lockout for web commands
  elseif ev == "monitor_touch" then
    if ui then
      local m_e = core.events.new_mouse_event(ev, a, b, c)
      if m_e then ui.handle_mouse(m_e) end
      if info.rebuild then info.rebuild = false; start_hmi() end   -- e.g. theme changed
    end
  elseif ev == "peripheral" or ev == "peripheral_detach" or ev == "monitor_resize" then
    if peripheral.getType(a) == "monitor" or ev == "monitor_resize" or info.monitor == a then start_hmi() end
  end
  if web.sys_req then running = false end                     -- reboot / update from the webapp
end

-- safe stop: all outputs off
for i = 1, #cfg.producers do E.out[i] = false end
write_outputs()
if E.modes_dirty then E.save_modes(MODES_FILE) end
if web.sys_req then
  weblink.perform(web, shell)                                 -- installs (if asked) and reboots
end
web.close()
term.setBackgroundColor(colors.black); term.setTextColor(colors.white); term.clear(); term.setCursorPos(1, 1)
print("PLC stopped - all machine outputs OFF. Type 'startup' to restart.")

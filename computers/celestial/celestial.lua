-- celestial.lua — remote I/O station on the PLC link: pulses a redstone relay into the
-- Draconic Evolution Celestial Manipulator when the fusion PLC asks for a sunrise.
-- Wiring: ender modem (link) + wired modem to a Redstone Relay touching the manipulator.
-- Settings: config.lua (before the web link update they were at the top of this file).
local CFG = require("config")
local plclink = require("plclink")
local weblink = require("weblink")
local STATE_FILE = "/celestial_state.db"

-- upgrading from the single-file version: the installer kept the old file in /.backup, so take the
-- relay and side from there until config.lua has them (nothing is written for you)
local migrated = nil
if CFG.relay == nil and fs.exists("/.backup/celestial.lua") then
  local f = fs.open("/.backup/celestial.lua", "r")
  local old = f.readAll()
  f.close()
  local relay = old:match('relay%s*=%s*"([%w_%-:]+)"')
  local side = old:match('side%s*=%s*"(%a+)"')
  if relay then
    CFG.relay, CFG.side = relay, side or CFG.side
    migrated = ("using relay %s / %s from the old celestial.lua - put it in config.lua"):format(relay, CFG.side)
  end
end

local modem = peripheral.find("modem", function(_, m) return m.isWireless() end) or error("no ender/wireless modem")
modem.open(CFG.link.channel)

local log = {}
local function add_log(t)
  table.insert(log, 1, ("%s  %s"):format(textutils.formatTime(os.time(), true), t))
  if #log > 30 then table.remove(log) end
end
local link = plclink.new(CFG.link, CFG.name, add_log)
if migrated then add_log(migrated) end

-- remember the last request we served, so a reboot never repeats an old pulse
local last_id, pulses, refused = nil, 0, nil
if fs.exists(STATE_FILE) then
  local f = fs.open(STATE_FILE, "r"); local d = textutils.unserialize(f.readAll()); f.close()
  if type(d) == "table" then last_id, pulses = d.last_id, d.pulses or 0 end
end
local function save()
  local f = fs.open(STATE_FILE, "w"); f.write(textutils.serialize({ last_id = last_id, pulses = pulses })); f.close()
end

local ALL = { "top", "bottom", "left", "right", "front", "back" }
local function relay_dev() return CFG.relay and peripheral.wrap(CFG.relay) or redstone end
local function output(on)
  local dev = relay_dev()
  if not dev then return false end
  local sides = (CFG.side == "all") and ALL or { CFG.side }
  for _, s in ipairs(sides) do pcall(dev.setOutput, s, on) end
  return true
end
output(false)

local function is_night(t) return t >= CFG.dusk or t < CFG.dawn end
local function hhmm(t) return ("%02d:%02d"):format(math.floor(t), math.floor((t % 1) * 60)) end

local pulse_timer, last_pulse = nil, -1e9
-- one pulse, with the station's own interlocks; returns ok, message
local function pulse(now, id, who)
  local t = os.time()
  if pulse_timer then return false, "a pulse is running" end
  if not is_night(t) then return false, "not night here (" .. hhmm(t) .. ")" end
  if now - last_pulse < CFG.min_gap then return false, "too soon after the last pulse" end
  if not output(true) then return false, "relay " .. tostring(CFG.relay) .. " MISSING" end
  last_id, last_pulse, pulses = id or last_id, now, pulses + 1
  pulse_timer = os.startTimer(CFG.pulse_s)
  save()
  add_log(("sunrise pulse #%d at %s (%s)"):format(pulses, hhmm(t), who))
  return true, ("pulse #%d"):format(pulses)
end

local function handle_request(now)
  local req, ok = link.peer(CFG.master, now)
  if not ok or type(req) ~= "table" or type(req.sun) ~= "table" then return end
  local s = req.sun
  if not s.want or not s.id or s.id == last_id or pulse_timer then return end
  local done, why = pulse(now, s.id, CFG.master)
  refused = (not done) and why or nil
  if not done and why:find("MISSING") then add_log(why) end
end

-- web link -------------------------------------------------------------------------------------
local function export()
  local t, now = os.time(), os.clock()
  local _, ok, age = link.peer(CFG.master, now)
  return {
    time = t, night = is_night(t), dusk = CFG.dusk, dawn = CFG.dawn, pulses = pulses, last_id = last_id,
    refused = refused, pulsing = pulse_timer ~= nil, relay = CFG.relay or ("computer " .. CFG.side),
    relay_ok = CFG.relay == nil or peripheral.isPresent(CFG.relay), side = CFG.side, migrated = migrated,
    master = CFG.master, link_ok = ok == true, link_lost = age ~= nil and not ok,
    last_pulse_ago = last_pulse > -1e9 and (now - last_pulse) or nil, min_gap = CFG.min_gap,
    log = { table.unpack(log, 1, math.min(#log, 30)) },
    metrics = { time = t, pulses = pulses },
  }
end

local web = weblink.new{
  cfg = CFG.web, role = "celestial", name = "Celestial station",
  schema = {
    title = "Celestial station", view = "celestial", icon = "sun",
    metrics = { time = { label = "Game time", unit = "h", group = "Station", digits = 2 },
                pulses = { label = "Sunrise pulses", group = "Station" } },
    commands = {
      { id = "pulse", label = "Skip to sunrise", role = "operator",
        confirm = "Pulse the Celestial Manipulator now? It only works at night." },
    },
    alarms = {
      { id = "link", path = "link_lost", op = "truthy", delay = 5, sev = "warning", text = "Link to {master} lost" },
      { id = "relay", path = "relay_ok", op = "falsy", sev = "warning", text = "Relay {relay} missing" },
      { id = "refused", path = "refused", op = "truthy", delay = 60, sev = "info", text = "Sunrise refused: {refused}" },
    },
    widgets = {
      { w = "stat", label = "Game time", path = "time", unit = "h", digits = 2 },
      { w = "status", label = "Sky", path = "night", ok = false, ok_text = "Day", bad_text = "Night" },
      { w = "status", label = "Link to master", path = "link_ok", ok_text = "OK", bad_text = "Lost" },
      { w = "stat", label = "Pulses", path = "pulses" },
      { w = "buttons", cmds = { "pulse" } },
      { w = "log", label = "Log", path = "log" },
    },
  },
  export = export,
  command = function(cmd, args, user)
    if cmd == "pulse" then
      local ok, msg = pulse(os.clock(), nil, user)
      return ok, msg
    end
    return false, "unknown command"
  end,
  log = add_log,
}

local function draw()
  term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
  if web.identifying(os.clock()) then
    term.setBackgroundColor(colors.yellow); term.setTextColor(colors.black); term.clearLine()
    print(" >>> IDENTIFY - this computer was picked in the webapp <<<")
    term.setBackgroundColor(colors.black)
  end
  term.setTextColor(colors.yellow); print("CELESTIAL  (Celestial Manipulator I/O)   Ctrl+T = stop")
  term.setTextColor(colors.white)
  local _, ok = link.peer(CFG.master, os.clock())
  print(("game time %s   %s"):format(hhmm(os.time()), is_night(os.time()) and "NIGHT" or "day"))
  print(("link %s: %s   pulses %d"):format(CFG.master, ok and "OK" or "LOST", pulses))
  print("relay: " .. tostring(CFG.relay or ("computer " .. CFG.side)) .. (pulse_timer and "   ON" or "   off"))
  term.setTextColor(web.mode == "online" and colors.lime or colors.lightGray)
  print(web.status() .. "   [W] web control " .. (web.remote() and "ON" or "OFF"))
  if refused then term.setTextColor(colors.orange); print("last refusal: " .. refused) end
  term.setTextColor(colors.lightGray); print("")
  local _, h = term.getSize()
  local _, y = term.getCursorPos()
  for i = 1, math.min(#log, h - y) do print(log[i]) end
end

add_log("started")
local tick = os.startTimer(0.5)
while true do
  local ev, a, b, c, d = os.pullEventRaw()
  if ev == "terminate" then break
  elseif ev == "modem_message" and b == CFG.link.channel then
    link.on_message(d, os.clock())
  elseif ev == "timer" and a == pulse_timer then
    output(false); pulse_timer = nil
  elseif ev == "timer" and a == tick then
    local now = os.clock()
    handle_request(now)
    link.tick(now, modem, { ack = last_id, pulses = pulses, time = os.time(), refused = refused })
    web.tick(now)
    draw()
    tick = os.startTimer(0.5)
  elseif ev:sub(1, 10) == "websocket_" then
    web.on_event(ev, a, b, c)
  elseif ev == "key" and a == keys.w then
    web.toggle_remote()
  end
  if web.sys_req then break end
end
output(false)
if web.sys_req then weblink.perform(web, shell) end
web.close()
term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
print("CELESTIAL stopped, relay off. Type 'startup' to restart.")

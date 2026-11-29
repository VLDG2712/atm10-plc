-- celestial.lua — remote I/O station on the PLC link: pulses a redstone relay into the
-- Draconic Evolution Celestial Manipulator when the fusion PLC asks for a sunrise.
-- Wiring: ender modem (link) + wired modem to a Redstone Relay touching the manipulator.
local CFG = {
  name     = "CELESTIAL",
  link     = { channel = 4201, period = 1, timeout = 5 },   -- same as both PLCs
  master   = "FUSION",            -- only this station may ask for a sunrise
  relay    = nil,                 -- SET THIS: e.g. "redstone_relay_9"; nil = this computer's own side
  side     = "back",              -- relay/computer side facing the manipulator ("all" = every side)
  pulse_s  = 1,                   -- length of the redstone pulse
  dusk     = 18.0, dawn = 6.0,    -- own interlock: only pulse when it really is night here too
  min_gap  = 20,                  -- seconds between two pulses at most
}
local STATE_FILE = "/celestial_state.db"
local plclink = require("plclink")

local modem = peripheral.find("modem", function(_, m) return m.isWireless() end) or error("no ender/wireless modem")
modem.open(CFG.link.channel)

local log = {}
local function add_log(t)
  table.insert(log, 1, ("%s  %s"):format(textutils.formatTime(os.time(), true), t))
  if #log > 12 then table.remove(log) end
end
local link = plclink.new(CFG.link, CFG.name, add_log)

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
local function output(on)
  local dev = CFG.relay and peripheral.wrap(CFG.relay) or redstone
  if not dev then return false end
  local sides = (CFG.side == "all") and ALL or { CFG.side }
  for _, s in ipairs(sides) do pcall(dev.setOutput, s, on) end
  return true
end
output(false)

local function is_night(t) return t >= CFG.dusk or t < CFG.dawn end
local function hhmm(t) return ("%02d:%02d"):format(math.floor(t), math.floor((t % 1) * 60)) end

local pulse_timer, last_pulse = nil, -1e9
local function handle_request(now)
  local req, ok = link.peer(CFG.master, now)
  if not ok or type(req) ~= "table" or type(req.sun) ~= "table" then return end
  local s = req.sun
  if not s.want or not s.id or s.id == last_id or pulse_timer then return end
  local t = os.time()
  if not is_night(t) then refused = "not night here (" .. hhmm(t) .. ")"; return end
  if now - last_pulse < CFG.min_gap then refused = "too soon after last pulse"; return end
  if not output(true) then refused = "relay " .. tostring(CFG.relay) .. " MISSING"; add_log(refused); return end
  refused = nil
  last_id, last_pulse, pulses = s.id, now, pulses + 1
  pulse_timer = os.startTimer(CFG.pulse_s)
  save()
  add_log(("sunrise pulse #%d at %s"):format(pulses, hhmm(t)))
end

local function draw()
  term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
  term.setTextColor(colors.yellow); print("CELESTIAL  (Celestial Manipulator I/O)   Ctrl+T = stop")
  term.setTextColor(colors.white)
  local _, ok = link.peer(CFG.master, os.clock())
  print(("game time %s   %s"):format(hhmm(os.time()), is_night(os.time()) and "NIGHT" or "day"))
  print(("link %s: %s   pulses %d"):format(CFG.master, ok and "OK" or "LOST", pulses))
  print("relay: " .. tostring(CFG.relay or ("computer " .. CFG.side)) .. (pulse_timer and "   ON" or "   off"))
  if refused then term.setTextColor(colors.orange); print("last refusal: " .. refused) end
  term.setTextColor(colors.lightGray); print("")
  for i = 1, #log do print(log[i]) end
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
    draw()
    tick = os.startTimer(0.5)
  end
end
output(false)
term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
print("CELESTIAL stopped, relay off. Type 'startup' to restart.")

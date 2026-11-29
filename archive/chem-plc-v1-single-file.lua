-- plc.lua — central PLC for the chemical plant (CC:Tweaked)
-- Receives tank levels from tank_tx.lua computers (ender modem), runs a fixed scan cycle,
-- switches the producing machines by redstone (machines set to "active with signal").

local CFG = {
  channel    = 4200,   -- same as the transmitters
  scan       = 0.5,    -- scan period in seconds
  stale_s    = 5,      -- no report for this long = signal lost (like a broken 4-20 mA wire)
  estop_side = "left", -- redstone input, lever ON = OK. nil = no E-stop
  reset_side = "right",-- redstone input, button
}

-- Tanks shown on the HMI, in this order (tags must match each tank_tx.lua CFG.tag)
local TANKS = { "H2", "O2", "CL2", "HCL", "H2SO4", "HF", "UF6" }

-- Machines. One redstone line each.
--   tags  : the tank(s) this machine fills. Starts when ANY is below low, stops when ALL are above high.
--   needs : input tanks that must have signal and be above the given level, else the machine stays OFF.
--   out   : { relay = "redstone_relay_0", side = "top" }  (Redstone Relay on the wired network)
--        or { side = "back" }                             (this computer's own side)
local PRODUCERS = {
  { name = "Separator water",  tags = { "H2", "O2" }, low = 0.30, high = 0.90, needs = {},
    out = { relay = "redstone_relay_0", side = "top" } },
  { name = "Separator brine",  tags = { "CL2" },      low = 0.30, high = 0.90, needs = {},
    out = { relay = "redstone_relay_0", side = "bottom" } },
  { name = "Infuser HCl",      tags = { "HCL" },      low = 0.30, high = 0.90, needs = { H2 = 0.05, CL2 = 0.05 },
    out = { relay = "redstone_relay_0", side = "north" } },
  { name = "Sulfuric line",    tags = { "H2SO4" },    low = 0.30, high = 0.90, needs = { O2 = 0.05 },
    out = { relay = "redstone_relay_0", side = "south" } },
  { name = "Dissolution HF",   tags = { "HF" },       low = 0.30, high = 0.90, needs = { H2SO4 = 0.20 }, -- ore processing keeps priority
    out = { relay = "redstone_relay_0", side = "east" } },
  { name = "Infuser UF6",      tags = { "UF6" },      low = 0.30, high = 0.90, needs = { HF = 0.05 },
    out = { relay = "redstone_relay_0", side = "west" } },
}

---------------------------------------------------------------- runtime
local modem = peripheral.find("modem", function(_, m) return m.isWireless() end) or error("no ender/wireless modem")
modem.open(CFG.channel)
local mon = peripheral.find("monitor")

local tanks = {}           -- latest report per tag, filled by the receive handler
local I, Q, M = {}, {}, { req = {}, why = {}, fault = false, fault_text = "", scan_ms = 0 }
local now = os.clock

local function R_TRIG(r, clk) local q = clk and not r.prev; r.prev = clk; return q end
local rstEdge = {}

local function onModem(ch, msg)
  if ch ~= CFG.channel or type(msg) ~= "table" or msg.proto ~= "tankplc" or not msg.tag then return end
  local t = tanks[msg.tag] or {}
  t.level, t.amount, t.cap, t.chem = msg.level, msg.amount, msg.cap, msg.chem
  t.tx_ok, t.err, t.rx = msg.ok ~= false, msg.err, now()
  tanks[msg.tag] = t
end

local outWarned = {}
local function setOut(out, on)
  if out.relay then
    local r = peripheral.wrap(out.relay)
    if r then r.setOutput(out.side, on)
    elseif not outWarned[out.relay] then outWarned[out.relay] = true; print("WARNING: relay " .. out.relay .. " not found") end
  else
    redstone.setOutput(out.side, on)
  end
end

local function readInputs()
  I.estop_ok = (CFG.estop_side == nil) or redstone.getInput(CFG.estop_side)
  I.reset    = CFG.reset_side and redstone.getInput(CFG.reset_side) or false
  I.tank = {}
  local t0 = now()
  for tag, t in pairs(tanks) do
    local stale = (t0 - t.rx) >= CFG.stale_s
    I.tank[tag] = { level = t.level or 0, ok = t.tx_ok and not stale, stale = stale, err = t.err }
  end
end

local function signalProblem(tag)
  local t = I.tank[tag]
  if not t then return tag .. " no signal" end
  if t.stale then return tag .. " signal lost" end
  if not t.ok then return tag .. " tx fault" end
  return nil
end

local function program()
  -- 1. E-stop -> latched fault; reset needs E-stop released + button edge
  if not I.estop_ok and not M.fault then M.fault, M.fault_text = true, "E-STOP" end
  if R_TRIG(rstEdge, I.reset) and I.estop_ok then M.fault, M.fault_text = false, "" end

  -- 2. each machine: hysteresis on its own tank(s) + interlocks on its inputs
  for i, p in ipairs(PRODUCERS) do
    local why
    local anyLow, allHigh = false, true
    for _, tag in ipairs(p.tags) do
      why = why or signalProblem(tag)
      local t = I.tank[tag]
      if t and t.ok then
        if t.level < p.low then anyLow = true end
        if t.level <= p.high then allHigh = false end
      end
    end
    if why == nil then
      if anyLow then M.req[i] = true elseif allHigh then M.req[i] = false end
    end
    for tag, minLevel in pairs(p.needs) do
      why = why or signalProblem(tag)
      local t = I.tank[tag]
      if why == nil and t.level <= minLevel then why = ("%s below %d%%"):format(tag, minLevel * 100) end
    end
    if M.fault then why = M.fault_text end
    Q[i] = (why == nil) and (M.req[i] == true)          -- fail safe: any doubt -> machine OFF
    M.why[i] = why or (Q[i] and "filling" or "full enough")
  end
end

local function writeOutputs()
  for i, p in ipairs(PRODUCERS) do setOut(p.out, Q[i] == true) end
end

local function hmi()
  if not mon then return end
  mon.setTextScale(0.5); mon.setBackgroundColor(colors.black); mon.clear()
  local y = 1
  local function line(txt, col) mon.setCursorPos(1, y); mon.setTextColor(col or colors.white); mon.write(txt); y = y + 1 end
  line(("CHEM PLANT PLC   scan %.0f ms"):format(M.scan_ms), colors.cyan)
  line(M.fault and ("FAULT: " .. M.fault_text .. "  (press reset)") or "SYSTEM OK", M.fault and colors.red or colors.lime)
  y = y + 1
  line("TANKS", colors.yellow)
  for _, tag in ipairs(TANKS) do
    local t = I.tank[tag]
    local p = signalProblem(tag)
    local bar = ""
    if not p then bar = string.rep("#", math.floor(t.level * 20 + 0.5)) .. string.rep(".", 20 - math.floor(t.level * 20 + 0.5)) end
    line(("%-6s %s %s"):format(tag, p and "  ----" or ("%5.1f%%"):format(t.level * 100), p or bar),
         p and colors.orange or colors.white)
  end
  y = y + 1
  line("MACHINES", colors.yellow)
  for i, p in ipairs(PRODUCERS) do
    line(("%-16s %-4s %s"):format(p.name, Q[i] and "RUN" or "STOP", M.why[i] or ""),
         Q[i] and colors.lime or (M.why[i] == "full enough" and colors.white or colors.orange))
  end
end

-- all outputs off at start
for _, p in ipairs(PRODUCERS) do setOut(p.out, false) end
print("plc running, channel " .. CFG.channel)

-- NOTE: sleep() would throw away modem messages, so the scan is driven by a timer
-- and incoming messages are handled between scans.
local timer = os.startTimer(CFG.scan)
while true do
  local ev, a, b, c, d = os.pullEvent()
  if ev == "modem_message" then
    onModem(b, d)                                      -- b = channel, d = message
  elseif ev == "timer" and a == timer then
    local t0 = now()
    readInputs(); program(); writeOutputs()
    M.scan_ms = (now() - t0) * 1000
    hmi()
    timer = os.startTimer(CFG.scan)
  end
end

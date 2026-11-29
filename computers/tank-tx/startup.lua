-- tank-tx/startup.lua — level transmitter for ONE Mekanism Dynamic Tank (CC:Tweaked)
-- Computer + wired modem/cable to the tank's Dynamic Valve + ender (or wireless) modem.
-- Sends the level to the PLC every CFG.period seconds, like a 4-20 mA level transmitter,
-- and shows a local status/debug screen on the computer itself.
--
-- Controls (advanced computer: click the buttons; any computer: keys)
--   [P] pause / resume TX   (test the PLC's "signal lost" handling)
--   [D] debug view          (last message + log)
--   [Q] / Ctrl+T  exit      (transmitting stops -> PLC sees signal lost after 5 s)

local CFG = {
  tag     = "HCL",   -- unique name of this tank: must match the PLC's PRODUCERS/needs tags
  channel = 4200,    -- PLC listens here. Keep away from cc-mek-scada's channels.
  period  = 1,       -- seconds between reports
  kind    = "chemical", -- "chemical" (gases, acids...) or "fluid" (water, brine, sodium...)
  tank    = nil,     -- optional exact peripheral name, e.g. "dynamicValve_3" (printed when you
                     -- right-click the wired modem). nil = the only tank found on the network.
}

---------------------------------------------------------------- hardware
local modem = peripheral.find("modem", function(_, m) return m.isWireless() end)
  or error("no ender/wireless modem attached")

local tank, tankName, tankProblem
local function findTank()
  if CFG.tank then
    tank, tankName = peripheral.wrap(CFG.tank), CFG.tank
    tankProblem = tank and nil or ("'" .. CFG.tank .. "' not found")
    return
  end
  local found = {}
  for _, name in ipairs(peripheral.getNames()) do
    local p = peripheral.wrap(name)
    if p and (p.getFilledPercentage or (p.getStored and p.getTankCapacity)) then table.insert(found, name) end
  end
  if #found == 1 then tank, tankName, tankProblem = peripheral.wrap(found[1]), found[1], nil
  elseif #found == 0 then tank, tankName, tankProblem = nil, nil, "no tank on network (right-click the wired modem?)"
  else tank, tankName, tankProblem = nil, nil, "several tanks: " .. table.concat(found, ", ") .. " -> set CFG.tank" end
end

-- read level 0..1 plus details.
-- Mekanism Dynamic Tank (1.21): getStored(), getFilledPercentage() (already uses the right
-- capacity for what's inside), getTankCapacity() = FLUID capacity, getChemicalTankCapacity() = CHEMICAL capacity.
local function read()
  local level, amount, cap, chem
  if tank.getStored then
    local s = tank.getStored()
    if type(s) == "table" then amount, chem = s.amount, s.name else amount = s end
  end
  if CFG.kind == "chemical" and tank.getChemicalTankCapacity then cap = tank.getChemicalTankCapacity()
  elseif tank.getTankCapacity then cap = tank.getTankCapacity() end
  if tank.getFilledPercentage then level = tank.getFilledPercentage()
  elseif amount and cap and cap > 0 then level = amount / cap end
  if type(level) ~= "number" then error("cannot read level - check peripheral.getMethods(\"" .. tostring(tankName) .. "\")") end
  return level, amount, cap, chem
end

---------------------------------------------------------------- state
local S = {
  seq = 0, sent = 0, errors = 0, paused = false, debug = false,
  ok = false, level = 0, amount = nil, cap = nil, chem = nil, err = nil,
  lastTx = nil, lastMsg = nil, start = os.clock(),
}
local LOG, LOG_MAX = {}, 8
local function log(txt)
  table.insert(LOG, 1, ("[%6.1f] %s"):format(os.clock() - S.start, txt))
  if #LOG > LOG_MAX then table.remove(LOG) end
end

local function transmit()
  if not tank then findTank() end
  S.seq = S.seq + 1
  local msg = { proto = "tankplc", v = 1, tag = CFG.tag, seq = S.seq }
  local wasOk = S.ok
  if tank then
    local ok, a, b, c, d = pcall(read)
    S.ok = ok
    if ok then S.level, S.amount, S.cap, S.chem, S.err = a, b, c, d, nil
    else S.err = tostring(a); tank = nil end        -- re-discover next time (valve may be gone)
  else
    S.ok, S.err = false, tankProblem
  end
  msg.ok = S.ok
  if S.ok then msg.level, msg.amount, msg.cap, msg.chem = S.level, S.amount, S.cap, S.chem
  else msg.err = S.err; S.errors = S.errors + 1 end
  if S.ok ~= wasOk then log(S.ok and "tank read OK" or ("READ FAULT: " .. tostring(S.err))) end
  S.lastMsg = msg
  if not S.paused then
    modem.transmit(CFG.channel, CFG.channel, msg)
    S.sent, S.lastTx = S.sent + 1, os.clock()
  end
end

---------------------------------------------------------------- screen
local W, H = term.getSize()
local C = term.isColor()
local BTN = {}
local function at(x, y, s, fg, bg)
  term.setCursorPos(x, y)
  if bg then term.setBackgroundColor(bg) end
  if fg then term.setTextColor(fg) end
  term.write(s)
end
local function fill(x, y, w, h, bg)
  term.setBackgroundColor(bg)
  for r = y, y + h - 1 do term.setCursorPos(x, r); term.write(string.rep(" ", w)) end
end
local function button(x, y, label, bg, action)
  at(x, y, " " .. label .. " ", colors.white, bg)
  table.insert(BTN, { x1 = x, x2 = x + #label + 1, y = y, action = action })
  return x + #label + 3
end
local function num(n)
  if type(n) ~= "number" then return "?" end
  local s = tostring(math.floor(n + 0.5))
  return s:reverse():gsub("(%d%d%d)", "%1,"):reverse():gsub("^,", "")
end

local actions = {}

local function drawMain(top)
  -- level bar
  local bx, by, bw, bh = 2, top + 1, 7, H - top - 4
  fill(bx - 1, by - 1, bw + 2, bh + 2, colors.gray)
  fill(bx, by, bw, bh, colors.black)
  local f = math.floor(bh * (S.ok and S.level or 0) + 0.5)
  if f > 0 then fill(bx, by + bh - f, bw, f, S.ok and colors.lime or colors.red) end
  local pct = S.ok and ("%5.1f%%"):format(S.level * 100) or " ---- "
  at(bx, by + bh + 1, pct, colors.white, colors.black)

  -- info
  local x, y = 12, top + 1
  local function row(k, v, col)
    at(x, y, ("%-9s"):format(k), colors.lightGray, colors.black)
    at(x + 9, y, tostring(v):sub(1, W - x - 9), col or colors.white, colors.black)
    y = y + 1
  end
  row("Tank", tankName or "-", tankName and colors.white or colors.orange)
  row("Chemical", S.chem or "-")
  row("Amount", S.cap and (num(S.amount) .. " / " .. num(S.cap) .. " mB") or num(S.amount))
  row("Status", S.ok and "OK" or ("FAULT: " .. tostring(S.err)), S.ok and colors.lime or colors.red)
  y = y + 1
  row("TX", S.paused and "PAUSED (PLC will see signal lost)" or ("ch " .. CFG.channel .. " every " .. CFG.period .. " s"),
      S.paused and colors.orange or colors.white)
  row("Sent", num(S.sent) .. "   seq #" .. S.seq)
  row("Last TX", S.lastTx and ("%.1f s ago"):format(os.clock() - S.lastTx) or "never")
  row("Errors", num(S.errors), S.errors > 0 and colors.orange or colors.white)
  row("Uptime", ("%d s"):format(os.clock() - S.start))
end

local function drawDebug(top)
  local y = top + 1
  at(2, y, "Last message:", colors.yellow, colors.black); y = y + 1
  local m = S.lastMsg and textutils.serialize(S.lastMsg, { compact = true }) or "(none yet)"
  while #m > 0 and y < top + 5 do at(2, y, m:sub(1, W - 2), colors.white, colors.black); m = m:sub(W - 1); y = y + 1 end
  y = y + 1
  at(2, y, "Log:", colors.yellow, colors.black); y = y + 1
  for i = 1, #LOG do
    if y > H - 2 then break end
    at(2, y, LOG[i]:sub(1, W - 2), colors.lightGray, colors.black); y = y + 1
  end
end

local function draw()
  BTN = {}
  W, H = term.getSize()
  term.setBackgroundColor(colors.black); term.clear()
  -- header
  fill(1, 1, W, 1, S.ok and colors.blue or colors.red)
  at(2, 1, ("TANK TX  %s"):format(CFG.tag), colors.white)
  button(W - 7, 1, "EXIT", colors.red, actions.exit)
  if S.debug then drawDebug(2) else drawMain(2) end
  -- footer buttons
  fill(1, H, W, 1, colors.gray)
  local x = 2
  x = button(x, H, S.paused and "RESUME TX" or "PAUSE TX", S.paused and colors.green or colors.orange, actions.pause)
  x = button(x, H, S.debug and "STATUS" or "DEBUG", colors.blue, actions.debug)
  if not C then at(x, H, "keys: P D Q", colors.white, colors.gray) end
end

local running = true
actions.exit  = function() running = false end
actions.pause = function() S.paused = not S.paused; log(S.paused and "TX paused by user" or "TX resumed") end
actions.debug = function() S.debug = not S.debug end

---------------------------------------------------------------- main loop
findTank()
log("started, tag " .. CFG.tag .. ", channel " .. CFG.channel)
local txTimer, uiTimer = os.startTimer(0), os.startTimer(0.5)
while running do
  local ev, a, b, c = os.pullEventRaw()
  if ev == "terminate" then running = false
  elseif ev == "timer" and a == txTimer then transmit(); draw(); txTimer = os.startTimer(CFG.period)
  elseif ev == "timer" and a == uiTimer then draw(); uiTimer = os.startTimer(0.5)
  elseif ev == "mouse_click" then
    for _, bt in ipairs(BTN) do
      if c == bt.y and b >= bt.x1 and b <= bt.x2 then bt.action(); draw(); break end
    end
  elseif ev == "key" then
    if a == keys.q then actions.exit()
    elseif a == keys.p then actions.pause(); draw()
    elseif a == keys.d then actions.debug(); draw() end
  elseif ev == "term_resize" or ev == "peripheral" or ev == "peripheral_detach" then
    if ev ~= "term_resize" then tank = nil; log(ev .. ": " .. tostring(a)) end
    draw()
  end
end

term.setBackgroundColor(colors.black); term.setTextColor(colors.white); term.clear(); term.setCursorPos(1, 1)
print("tank_tx " .. CFG.tag .. " stopped - not transmitting. Type 'startup' to run again.")

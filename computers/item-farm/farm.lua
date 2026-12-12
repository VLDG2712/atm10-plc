-- farm.lua — ITEM FARM PLC main program (CC:Tweaked + Advanced Peripherals ME Bridge + AE2)
-- Wiring: ME Bridge touching the computer or on a wired modem (it uses one AE2 channel);
--         optional Redstone Relays (wired modem) to switch harvesters. See README.md.
local cfg       = require("config")
local iengine   = require("iengine")
local weblink   = require("weblink")
local plclink   = require("plclink")
local webschema = require("webschema")

local STATE_FILE = "/farm_state.db"

local E = iengine.new(cfg)
E.load(STATE_FILE)
E.add_log("ITEM FARM PLC started")

-- PLC link: stock for the chem PLC's item interlock. Optional: without a wireless modem it stays off.
local link, modem = nil, nil
local function find_modem()
  modem = peripheral.find("modem", function(_, m) return m.isWireless() end)
  if modem and cfg.link and cfg.link.enabled then modem.open(cfg.link.channel) end
end
if cfg.link and cfg.link.enabled then
  link = plclink.new(cfg.link, cfg.name or "FARM", E.add_log)
  find_modem()
  if not modem then E.add_log("no ender modem: PLC link off (the chem PLC can't see the stock)") end
end
local function link_data()
  local items = {}
  for _, it in ipairs(cfg.items) do
    local s, st = E.set[it.tag], E.st[it.tag]
    items[it.tag] = { name = it.name, stock = st.stock, target = s.target, low = s.low, mode = s.mode, state = st.state }
  end
  return { me_ok = E.me_ok, items = items }
end

local web = weblink.new{
  cfg = cfg.web, role = "item-farm", name = "Item farm",
  schema = function() return webschema(cfg) end,
  export = E.export,
  command = E.remote_command,
  log = E.add_log,
}

-- peripherals ------------------------------------------------------------------------------
local dev = { relays = {} }
local function find_devices()
  if cfg.me then dev.me = peripheral.wrap(cfg.me)
  else dev.me = peripheral.find("me_bridge") or peripheral.find("meBridge") end
  dev.me_name = dev.me and peripheral.getName(dev.me) or nil
  E.farm_ok = {}
  for _, it in ipairs(cfg.items) do
    if it.farm and it.farm.relay then
      dev.relays[it.tag] = peripheral.wrap(it.farm.relay)
      E.farm_ok[it.tag] = dev.relays[it.tag] ~= nil
    elseif it.farm then
      dev.relays[it.tag] = redstone                     -- no relay: this computer's own side
    end
  end
end
find_devices()

-- call the first method of `names` the bridge has (names changed between AP versions).
-- returns value, err; value nil + "unsupported" when it has none of them.
local function mcall(names, ...)
  local me = dev.me
  if not me then return nil, "no ME Bridge" end
  for _, n in ipairs(names) do
    if type(me[n]) == "function" then
      local ok, v, err = pcall(me[n], ...)
      if not ok then return nil, tostring(v) end
      return v, err
    end
  end
  return nil, "unsupported"
end

local function amount_of(filter)
  local t, err = mcall({ "getItem" }, filter)
  if type(t) ~= "table" then
    if err == "no ME Bridge" or err == "unsupported" then return nil end
    return 0                                            -- not in the system at all = none in stock
  end
  return tonumber(t.count or t.amount) or 0
end

local function read_me()
  local r = { me_ok = false, me_name = dev.me_name, items = {} }
  if not dev.me then r.me_why = "no ME Bridge found"; return r end
  local online = mcall({ "isOnline", "isConnected" })
  if online == false then r.me_why = "ME Bridge not connected to a powered ME network"; return r end
  r.me_ok = true
  for _, it in ipairs(cfg.items) do
    local f = { name = it.item }
    local rd = { stock = amount_of(f) }
    if it.essence then rd.essence = amount_of({ name = it.essence }) end
    local c, cerr = mcall({ "isItemCrafting", "isCrafting" }, f, cfg.cpu)
    if cerr ~= "unsupported" then rd.crafting = c == true end
    local k, kerr = mcall({ "isItemCraftable", "isCraftable" }, f)
    if kerr ~= "unsupported" and k ~= nil then rd.craftable = k == true end
    r.items[it.tag] = rd
  end
  return r
end

local ALL = { "top", "bottom", "left", "right", "front", "back" }
local function set_farm(it, on)
  local d = dev.relays[it.tag]
  if not d then return end
  local side = it.farm.side or "all"
  if side == "all" then for _, s in ipairs(ALL) do pcall(d.setOutput, s, on) end
  else pcall(d.setOutput, side, on) end
end
for _, it in ipairs(cfg.items) do if it.farm then set_farm(it, false) end end

-- ME and relay I/O run in their own coroutine: peripheral calls that go to the server thread
-- would otherwise make the main loop miss modem/websocket/timer events (same as the fusion PLC).
local IN  = { me_ok = false, me_why = "no reading yet", items = {} }
local OUT = { crafts = {}, farms = {} }
local RESULTS = {}
local function io_loop()
  while true do
    local ok, err = pcall(function()
      local queue = OUT.crafts
      OUT.crafts = {}
      for _, c in ipairs(queue) do
        local done, why = mcall({ "craftItem" }, { name = c.item, count = c.count }, cfg.cpu)
        -- 0.7.x returns true/false (+ message); newer builds may return a job table
        local okc = done == true or type(done) == "table"
        RESULTS[#RESULTS + 1] = { tag = c.tag, count = c.count, ok = okc, err = why or (done == false and "refused") or nil }
      end
      IN = read_me()
      for _, it in ipairs(cfg.items) do
        if it.farm then set_farm(it, OUT.farms[it.tag] == true) end
      end
    end)
    if not ok then E.add_log("I/O error: " .. tostring(err)) end
    local id = os.startTimer(0.5)
    repeat local _, tid = os.pullEventRaw("timer") until tid == id
  end
end

local function term_status()
  term.setBackgroundColor(colors.black); term.clear(); term.setCursorPos(1, 1)
  if web.identifying(os.clock()) then
    term.setBackgroundColor(colors.yellow); term.setTextColor(colors.black); term.clearLine()
    print(" >>> IDENTIFY - this computer was picked in the webapp <<<")
    term.setBackgroundColor(colors.black)
  end
  term.setTextColor(colors.cyan); print("ITEM FARM PLC   Ctrl+T to stop (harvesters off)")
  term.setTextColor(E.me_ok and colors.lime or colors.red)
  print("ME: " .. (E.me_ok and ("online (" .. tostring(E.me_name) .. ")") or ("OFFLINE - " .. tostring(E.me_why))))
  term.setTextColor(colors.white)
  for _, it in ipairs(cfg.items) do
    local s, st = E.set[it.tag], E.st[it.tag]
    print(("%-9s %6s/%-6d %-8s %s%s"):format(it.name:sub(1, 9), st.stock and tostring(st.stock) or "?", s.target,
      st.state, it.farm and (st.farm and "farm ON " or "farm off ") or "", st.why or ""))
  end
  term.setTextColor(web.mode == "online" and colors.lime or colors.lightGray)
  print(web.status() .. "   [W] web control " .. (web.remote() and "ON" or "OFF"))
  print("")
  term.setTextColor(colors.lightGray)
  local _, h = term.getSize()
  local _, y = term.getCursorPos()
  for k = 1, math.max(0, h - y) do if E.log[k] then print(E.log[k]) end end
end

local function main_loop()
  local scan_timer = os.startTimer(cfg.scan)
  local running = true
  while running do
    local ev, a, b, c, d = os.pullEventRaw()
    if ev == "terminate" then
      running = false
    elseif ev == "timer" and a == scan_timer then
      local now = os.clock()
      local results = RESULTS
      RESULTS = {}
      local out = E.scan({ now = now, me_ok = IN.me_ok, me_name = IN.me_name, me_why = IN.me_why,
                           items = IN.items, results = results })
      for _, m in ipairs(E.take_manual()) do out.crafts[#out.crafts + 1] = m end
      for _, cr in ipairs(out.crafts) do OUT.crafts[#OUT.crafts + 1] = cr end
      OUT.farms = out.farms
      if link and modem then link.tick(now, modem, link_data()) end
      web.tick(now)
      if E.dirty then E.save(STATE_FILE) end
      term_status()
      scan_timer = os.startTimer(cfg.scan)
    elseif ev == "modem_message" then
      if link and cfg.link and b == cfg.link.channel then link.on_message(d, os.clock()) end
    elseif ev:sub(1, 10) == "websocket_" then
      web.on_event(ev, a, b, c)
    elseif ev == "key" and a == keys.w then
      web.toggle_remote()
    elseif ev == "peripheral" or ev == "peripheral_detach" then
      find_devices()
      if link then find_modem() end
    end
    if web.sys_req then running = false end
  end
end

parallel.waitForAny(main_loop, io_loop)

for _, it in ipairs(cfg.items) do if it.farm then set_farm(it, false) end end
if E.dirty then E.save(STATE_FILE) end
if web.sys_req then weblink.perform(web, shell) end
web.close()
term.setBackgroundColor(colors.black); term.setTextColor(colors.white); term.clear(); term.setCursorPos(1, 1)
print("ITEM FARM PLC stopped - harvesters OFF, running AE2 jobs finish. Type 'startup' to restart.")

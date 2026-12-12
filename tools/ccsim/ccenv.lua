-- ccenv.lua — a small CraftOS for ccsim: the CC:Tweaked APIs the atm10-plc programs use, implemented
-- on top of a few Python primitives in the global __py. Runs inside a Lua 5.2 runtime (lupa), which is
-- what CC:Tweaked's Cobalt VM is closest to. Not a full emulator: no monitors, no window API.
local py = __py
__py = nil

---------------------------------------------------------------- os / events
local function pack(...) return { n = select("#", ...), ... } end

os.clock = function() return py.clock() end
os.epoch = function(kind) return py.epoch(kind or "ingame") end
os.time = function(kind) if kind == nil or kind == "ingame" then return py.game_time() end return math.floor(py.epoch("utc") / 1000) end
os.day = function() return py.game_day() end
os.getComputerID = function() return py.computer_id() end
os.computerID = os.getComputerID
os.getComputerLabel = function() return py.computer_label() end
os.computerLabel = os.getComputerLabel
os.setComputerLabel = function(l) py.set_label(l) end
os.version = function() return "CraftOS 1.9 (ccsim)" end
os.startTimer = function(t) return py.start_timer(tonumber(t) or 0) end
os.cancelTimer = function(id) py.cancel_timer(id) end
os.queueEvent = function(...) py.queue_event(pack(...)) end
os.pullEventRaw = function(filter) return coroutine.yield(filter) end
os.pullEvent = function(filter)
  local ev = pack(os.pullEventRaw(filter))
  if ev[1] == "terminate" then error("Terminated", 0) end
  return table.unpack(ev, 1, ev.n)
end
os.reboot = function() py.reboot(); while true do coroutine.yield("__never") end end
os.shutdown = function() py.shutdown(); while true do coroutine.yield("__never") end end
os.date = function(fmt, t) return "" end

function sleep(t)
  local id = os.startTimer(t or 0)
  repeat local _, p = os.pullEvent("timer") until p == id
end

---------------------------------------------------------------- terminal (captured, no screen)
local W, H, cx, cy = 51, 19, 1, 1
term = {}
local function out(s) py.term_write(tostring(s)) end
function term.write(s) out(s); cx = cx + #tostring(s) end
function term.blit(s) term.write(s) end
function term.clear() py.term_clear() end
function term.clearLine() end
function term.getCursorPos() return cx, cy end
function term.setCursorPos(x, y) cx, cy = x, y; py.term_newline() end
function term.setCursorBlink() end
function term.getSize() return W, H end
function term.scroll() end
function term.isColor() return true end
term.isColour = term.isColor
function term.setTextColor() end
term.setTextColour = term.setTextColor
function term.setBackgroundColor() end
term.setBackgroundColour = term.setBackgroundColor
function term.getTextColor() return 1 end
function term.getBackgroundColor() return 32768 end
function term.setPaletteColor() end
function term.getPaletteColor() return 0, 0, 0 end
function term.redirect(t) return term end
function term.current() return term end
function term.native() return term end
function write(s) term.write(s) end
function print(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
  out(table.concat(parts, " ")); py.term_newline()
  cy = math.min(cy + 1, H); cx = 1
  return 1
end
function printError(...) py.log("ERROR " .. table.concat({ ... }, " ")); print(...) end

---------------------------------------------------------------- colors / keys
colors = { white = 1, orange = 2, magenta = 4, lightBlue = 8, yellow = 16, lime = 32, pink = 64, gray = 128,
           lightGray = 256, cyan = 512, purple = 1024, blue = 2048, brown = 4096, green = 8192, red = 16384,
           black = 32768 }
function colors.combine(...) local r = 0; for _, c in ipairs({ ... }) do r = bit32.bor(r, c) end; return r end
function colors.subtract(a, ...) for _, c in ipairs({ ... }) do a = bit32.band(a, bit32.bnot(c)) end; return a end
function colors.test(a, c) return bit32.band(a, c) == c end
function colors.toBlit(c)
  local i = 0
  while c > 1 do c = c / 2; i = i + 1 end
  return ("0123456789abcdef"):sub(i + 1, i + 1)
end
function colors.fromBlit(h) return 2 ^ (tonumber(h, 16) or 0) end
function colors.packRGB(r, g, b) return math.floor(r * 255) * 65536 + math.floor(g * 255) * 256 + math.floor(b * 255) end
function colors.unpackRGB(v) return math.floor(v / 65536) % 256 / 255, math.floor(v / 256) % 256 / 255, v % 256 / 255 end
colours = setmetatable({ grey = colors.gray, lightGrey = colors.lightGray }, { __index = colors })

keys = { a = 65, b = 66, c = 67, d = 68, e = 69, p = 80, q = 81, r = 82, s = 83, t = 84, w = 87, space = 32,
         enter = 257, numPadEnter = 335, backspace = 259, delete = 261, up = 265, down = 264, left = 263,
         right = 262, home = 268, leftShift = 340, rightShift = 344, leftCtrl = 341, rightCtrl = 345,
         leftAlt = 342, rightAlt = 346, tab = 258 }
function keys.getName(code) for k, v in pairs(keys) do if v == code then return k end end end

---------------------------------------------------------------- fs
fs = {}
local function norm(p)
  p = tostring(p):gsub("\\", "/")
  local parts = {}
  for seg in p:gmatch("[^/]+") do
    if seg == ".." then table.remove(parts) elseif seg ~= "." then parts[#parts + 1] = seg end
  end
  return table.concat(parts, "/")
end
fs.combine = function(a, ...) local p = a; for _, b in ipairs({ ... }) do p = p .. "/" .. b end; return norm(p) end
fs.exists = function(p) return py.fs_exists(norm(p)) end
fs.isDir = function(p) return py.fs_isdir(norm(p)) end
fs.isReadOnly = function() return false end
fs.list = function(p) return py.fs_list(norm(p)) end
fs.makeDir = function(p) py.fs_mkdir(norm(p)) end
fs.delete = function(p) py.fs_delete(norm(p)) end
fs.getDir = function(p) local n = norm(p); return n:match("^(.*)/[^/]*$") or "" end
fs.getName = function(p) local n = norm(p); return n:match("([^/]*)$") or n end
fs.getSize = function(p) local d = py.fs_read(norm(p)); return d and #d or 0 end
fs.getFreeSpace = function() return 1000000 end
fs.open = function(path, mode)
  path = norm(path)
  mode = mode or "r"
  if mode:sub(1, 1) == "r" then
    local data = py.fs_read(path)
    if data == nil then return nil, "/" .. path .. ": No such file" end
    local pos = 1
    local h = {}
    function h.readAll() local s = data:sub(pos); pos = #data + 1; return s end
    function h.readLine(keep)
      if pos > #data then return nil end
      local e = data:find("\n", pos, true)
      local line
      if e then line = data:sub(pos, keep and e or e - 1); pos = e + 1 else line = data:sub(pos); pos = #data + 1 end
      return line
    end
    function h.read(n) n = n or 1; if pos > #data then return nil end local s = data:sub(pos, pos + n - 1); pos = pos + n; return s end
    function h.close() end
    return h
  end
  local buf = {}
  if mode:sub(1, 1) == "a" then buf[1] = py.fs_read(path) or "" end
  local h = {}
  function h.write(s) buf[#buf + 1] = tostring(s) end
  function h.writeLine(s) buf[#buf + 1] = tostring(s) .. "\n" end
  function h.flush() py.fs_write(path, table.concat(buf)) end
  function h.close() py.fs_write(path, table.concat(buf)) end
  return h
end

---------------------------------------------------------------- textutils
textutils = {}
local function serialize_impl(v, indent, seen)
  local t = type(v)
  if t == "table" then
    if seen[v] then error("Cannot serialize table with recursive entries", 0) end
    seen[v] = true
    if next(v) == nil then seen[v] = nil; return "{}" end
    local lines, done = {}, {}
    local pad = indent .. "  "
    for i, x in ipairs(v) do lines[#lines + 1] = pad .. serialize_impl(x, pad, seen) .. ","; done[i] = true end
    local ks = {}
    for k in pairs(v) do if not done[k] then ks[#ks + 1] = k end end
    table.sort(ks, function(a, b) return tostring(a) < tostring(b) end)
    for _, k in ipairs(ks) do
      local key
      if type(k) == "string" and k:match("^[%a_][%w_]*$") then key = k else key = "[ " .. serialize_impl(k, pad, seen) .. " ]" end
      lines[#lines + 1] = pad .. key .. " = " .. serialize_impl(v[k], pad, seen) .. ","
    end
    seen[v] = nil
    return "{\n" .. table.concat(lines, "\n") .. "\n" .. indent .. "}"
  elseif t == "string" then return ("%q"):format(v)
  elseif t == "number" or t == "boolean" or t == "nil" then return tostring(v)
  end
  error("Cannot serialize type " .. t, 0)
end
textutils.serialize = function(v) return serialize_impl(v, "", {}) end
textutils.serialise = textutils.serialize
textutils.unserialize = function(s)
  local f = load("return " .. tostring(s), "unserialize", "t", {})
  if not f then return nil end
  local ok, r = pcall(f)
  return ok and r or nil
end
textutils.unserialise = textutils.unserialize

-- serializeJSON follows CC:Tweaked's rules (string keys -> object, numeric keys -> array, {} for empty,
-- numbers via tostring, repeated tables are an error) so ccsim catches the same mistakes the game would
local function json_str(s)
  return '"' .. s:gsub('[%c"\\]', function(c)
    local m = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
    return m[c] or ("\\u%04x"):format(c:byte())
  end) .. '"'
end
local function json_impl(v, tracking)
  local t = type(v)
  if t == "table" then
    if tracking[v] ~= nil then
      error(tracking[v] == false and "Cannot serialize table with repeated entries" or "Cannot serialize table with recursive entries", 0)
    end
    tracking[v] = true
    local result
    if next(v) == nil then
      result = "{}"
    else
      local obj, arr, nobj, largest = {}, {}, 0, 0
      for k, x in pairs(v) do
        if type(k) == "string" then obj[#obj + 1] = json_str(k) .. ":" .. json_impl(x, tracking); nobj = nobj + 1
        elseif type(k) == "number" and k > largest then largest = k end
      end
      for k = 1, largest do arr[#arr + 1] = v[k] == nil and "null" or json_impl(v[k], tracking) end
      if nobj > 0 or largest == 0 then result = "{" .. table.concat(obj, ",") .. "}" else result = "[" .. table.concat(arr, ",") .. "]" end
    end
    tracking[v] = false
    return result
  elseif t == "string" then return json_str(v)
  elseif t == "number" or t == "boolean" then return tostring(v)
  end
  error("Cannot serialize type " .. t, 0)
end
textutils.serializeJSON = function(v) return json_impl(v, {}) end
textutils.serialiseJSON = textutils.serializeJSON
textutils.unserializeJSON = function(s) return py.json_decode(s) end
textutils.unserialiseJSON = textutils.unserializeJSON
textutils.formatTime = function(t, twentyFour)
  local h, m = math.floor(t), math.floor((t % 1) * 60)
  if twentyFour then return ("%d:%02d"):format(h, m) end
  local ampm = h >= 12 and "PM" or "AM"
  h = h % 12; if h == 0 then h = 12 end
  return ("%d:%02d %s"):format(h, m, ampm)
end

---------------------------------------------------------------- peripherals, redstone, modems
local wrapped = {}
peripheral = {}
peripheral.getNames = function() return py.periph_names() end
peripheral.isPresent = function(n) return py.periph_type(n) ~= nil end
peripheral.getType = function(p)
  if type(p) == "table" then return p.__type end
  return py.periph_type(p)
end
peripheral.hasType = function(p, t) return peripheral.getType(p) == t end
peripheral.getName = function(p) return p.__name end
peripheral.call = function(n, m, ...) return py.periph_call(n, m, pack(...)) end
peripheral.getMethods = function(n) return py.periph_methods(n) end
peripheral.wrap = function(n)
  local typ = py.periph_type(n)
  if not typ then return nil end
  if wrapped[n] then return wrapped[n] end
  local p = { __name = n, __type = typ }
  for _, m in ipairs(py.periph_methods(n)) do
    p[m] = function(...) return py.periph_call(n, m, pack(...)) end
  end
  wrapped[n] = p
  return p
end
peripheral.find = function(typ, filter)
  local found = {}
  for _, n in ipairs(py.periph_names()) do
    if py.periph_type(n) == typ then
      local p = peripheral.wrap(n)
      if not filter or filter(n, p) then found[#found + 1] = p end
    end
  end
  return table.unpack(found)
end

redstone = {}
redstone.getInput = function(side) return py.rs_get(side) end
redstone.setOutput = function(side, on) py.rs_set(side, on and true or false) end
redstone.getOutput = function(side) return py.rs_out(side) end
redstone.getSides = function() return { "top", "bottom", "left", "right", "front", "back" } end
rs = redstone

---------------------------------------------------------------- http (websockets only)
local sockets = {}
http = {}
http.websocketAsync = function(url, headers)
  if type(url) == "table" then headers = url.headers; url = url.url end
  py.ws_connect(url, headers or {})
  return true
end
http.get = function() return nil, "ccsim: http.get is not available" end
http.checkURL = function() return true end
local function ws_handle(id)
  if sockets[id] then return sockets[id] end
  local h = {}
  function h.send(msg) if not py.ws_send(id, tostring(msg)) then error("attempt to use a closed file", 2) end end
  function h.close() py.ws_close(id) end
  function h.receive() error("ccsim: use websocket_message events", 2) end
  sockets[id] = h
  return h
end

---------------------------------------------------------------- parallel (port of CC's algorithm)
parallel = {}
local function run_until_limit(routines, limit)
  local count, living = #routines, #routines
  local filters, ev = {}, { n = 0 }
  while true do
    for n = 1, count do
      local r = routines[n]
      if r and (filters[r] == nil or filters[r] == ev[1] or ev[1] == "terminate") then
        local ok, param = coroutine.resume(r, table.unpack(ev, 1, ev.n))
        if not ok then error(param, 0) end
        filters[r] = param
        if coroutine.status(r) == "dead" then
          routines[n] = false
          living = living - 1
          if living <= limit then return n end
        end
      end
    end
    ev = pack(os.pullEventRaw())
  end
end
parallel.waitForAny = function(...)
  local fns = { ... }
  local cos = {}
  for i, f in ipairs(fns) do cos[i] = coroutine.create(f) end
  return run_until_limit(cos, #cos - 1)
end
parallel.waitForAll = function(...)
  local fns = { ... }
  local cos = {}
  for i, f in ipairs(fns) do cos[i] = coroutine.create(f) end
  return run_until_limit(cos, 0)
end

---------------------------------------------------------------- CC ROM modules the code needs
local ROM = {}
ROM["cc.strings"] = function()
  local m = {}
  function m.wrap(text, width)
    width = width or 51
    local lines = {}
    for para in (tostring(text) .. "\n"):gmatch("(.-)\n") do
      local line = ""
      for word in para:gmatch("%S+") do
        if #line == 0 then line = word
        elseif #line + 1 + #word <= width then line = line .. " " .. word
        else lines[#lines + 1] = line; line = word end
        while #line > width do lines[#lines + 1] = line:sub(1, width); line = line:sub(width + 1) end
      end
      lines[#lines + 1] = line
    end
    return lines
  end
  function m.ensure_width(line, width)
    line = tostring(line):sub(1, width)
    if #line < width then line = line .. (" "):rep(width - #line) end
    return line
  end
  function m.split(str, sep)
    local out = {}
    for piece in (str .. sep):gmatch("(.-)" .. sep:gsub("%p", "%%%0")) do out[#out + 1] = piece end
    return out
  end
  return m
end
ROM["cc.expect"] = function()
  local m = {}
  function m.expect(_, v) return v end
  function m.field(t, k) return t[k] end
  function m.range(n) return n end
  return setmetatable(m, { __call = function(_, _, v) return v end })
end

---------------------------------------------------------------- programs, require, shell
local G = _G
local function make_env()
  local env = setmetatable({}, { __index = G })
  local loaded = {}
  env.require = function(name)
    if loaded[name] ~= nil then return loaded[name] end
    if ROM[name] then loaded[name] = ROM[name](); return loaded[name] end
    local rel = name:gsub("%.", "/")
    for _, cand in ipairs({ rel .. ".lua", rel .. "/init.lua", rel }) do
      local src = py.fs_read(cand)
      if src then
        local f, err = load(src, "@/" .. cand, "t", env)
        if not f then error(err, 0) end
        local r = f(name)
        if r == nil then r = true end
        loaded[name] = r
        return r
      end
    end
    error("module '" .. name .. "' not found", 2)
  end
  env.package = { loaded = loaded, path = "?;?.lua;?/init.lua" }
  return env
end

local function run_file(path, ...)
  local p = norm(path)
  local src = py.fs_read(p) or py.fs_read(p .. ".lua")
  if not src then error("No such program: " .. path, 0) end
  local env = make_env()
  env.shell = shell
  env.arg = { [0] = path, ... }
  local f, err = load(src, "@/" .. p, "t", env)
  if not f then error(err, 0) end
  return f(...)
end

shell = {}
shell.run = function(cmd, ...)
  local args = { ... }
  if select("#", ...) == 0 then
    local words = {}
    for w in tostring(cmd):gmatch("%S+") do words[#words + 1] = w end
    cmd = table.remove(words, 1)
    args = words
  end
  local ok, err = pcall(run_file, cmd, table.unpack(args))
  if not ok then printError(tostring(err)); return false end
  return true
end
shell.getRunningProgram = function() return "" end
shell.dir = function() return "" end

---------------------------------------------------------------- the driver Python calls
local main, filter = nil, nil
function __boot(program)
  main = coroutine.create(function()
    local ok, err = pcall(run_file, program)
    if not ok then py.log("CRASH " .. tostring(err)); error(err, 0) end
  end)
  return __step(nil)
end

function __step(ev)
  if not main or coroutine.status(main) == "dead" then return "dead" end
  local args
  if ev == nil then
    args = { n = 0 }
  else
    args = { n = ev.n }
    for i = 1, ev.n do
      local v = ev[i]
      if type(v) == "table" and v.__ws then v = ws_handle(v.__ws) end
      args[i] = v
    end
    if filter ~= nil and args[1] ~= filter and args[1] ~= "terminate" then return "skipped" end
  end
  local ok, res = coroutine.resume(main, table.unpack(args, 1, args.n))
  if not ok then py.log("ERROR " .. tostring(res)); return "dead" end
  filter = res
  return coroutine.status(main)
end

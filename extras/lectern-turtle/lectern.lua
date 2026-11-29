-- lectern.lua — turtle that searches for a lectern (e.g. the library of a dungeon)
--
-- usage:  lectern <facing> [radius] [rings] [nodig]
--   facing  the direction the turtle faces when you start it: north/east/south/west (F3 screen)
--   radius  scan radius of the Geo Scanner (default 16; lowered automatically if too big)
--   rings   how many spiral rings to search (default 8)
--   nodig   don't break blocks (the turtle only moves through air - safer for the dungeon)
--
-- With a Geo Scanner (Advanced Peripherals) equipped it scans around itself and flies a square
-- spiral until it sees a lectern; bookshelves count as "library nearby" and it heads there.
-- Without a scanner it falls back to tunnelling the spiral and checking blocks next to itself.
-- When it finds one it stops on top of it, prints + saves the coordinates and waits:
--   R = return to the start,  Q = quit here.
-- Fuel: put coal/charcoal etc. in its inventory; it refuels by itself.

local args = { ... }
local FACING = (args[1] or "north"):lower()
local R      = tonumber(args[2]) or 16
local RINGS  = tonumber(args[3]) or 8
local DIG    = args[4] ~= "nodig"

local TARGET = { ["minecraft:lectern"] = true }
local HINT   = { ["minecraft:bookshelf"] = true, ["minecraft:chiseled_bookshelf"] = true }

------------------------------------------------------------------ position tracking (relative to start)
-- x = east, z = south, y = up (same axes as the scanner and the F3 screen)
local ORDER = { "north", "east", "south", "west" }
local DXZ   = { north = { 0, -1 }, east = { 1, 0 }, south = { 0, 1 }, west = { -1, 0 } }
local pos = { x = 0, y = 0, z = 0 }
local dir
for i, d in ipairs(ORDER) do if d == FACING then dir = i end end
if not dir then error("facing must be north, east, south or west (the way the turtle looks now)") end

local function say(fmt, ...) print(fmt:format(...)) end

local function refuel(need)
  if turtle.getFuelLevel() == "unlimited" then return true end
  if turtle.getFuelLevel() >= need then return true end
  for slot = 1, 16 do
    turtle.select(slot)
    while turtle.getFuelLevel() < need and turtle.refuel(1) do end
  end
  turtle.select(1)
  return turtle.getFuelLevel() >= need
end

local function turn_to(name)
  local want
  for i, d in ipairs(ORDER) do if d == name then want = i end end
  local diff = (want - dir) % 4
  if diff == 1 then turtle.turnRight()
  elseif diff == 2 then turtle.turnRight(); turtle.turnRight()
  elseif diff == 3 then turtle.turnLeft() end
  dir = want
end

-- one step with digging/attacking when blocked; returns false when it can't get through
local function step(move, detect, dig, attack, apply)
  for _ = 1, 30 do
    if not refuel(10) then say("OUT OF FUEL - put fuel in and press a key"); os.pullEvent("key") end
    if move() then apply(); return true end
    if detect() then
      if not DIG then return false end
      if not dig() then return false end              -- unbreakable (bedrock, protected dungeon block)
    else
      attack()                                         -- a mob is in the way
    end
    sleep(0.2)
  end
  return false
end
local function fwd()
  local d = DXZ[ORDER[dir]]
  return step(turtle.forward, turtle.detect, turtle.dig, turtle.attack,
    function() pos.x, pos.z = pos.x + d[1], pos.z + d[2] end)
end
local function up()
  return step(turtle.up, turtle.detectUp, turtle.digUp, turtle.attackUp, function() pos.y = pos.y + 1 end)
end
local function down()
  return step(turtle.down, turtle.detectDown, turtle.digDown, turtle.attackDown, function() pos.y = pos.y - 1 end)
end

-- straight-line travel: y first, then x, then z. If an axis is blocked it tries the others,
-- and if nothing moves it hops up one block and tries again (max 8 times).
local function go_to(tx, ty, tz)
  local stuck = 0
  while pos.x ~= tx or pos.y ~= ty or pos.z ~= tz do
    local moved = false
    if pos.y < ty then moved = up() elseif pos.y > ty then moved = down() end
    if not moved and pos.x ~= tx then turn_to(pos.x < tx and "east" or "west"); moved = fwd() end
    if not moved and pos.z ~= tz then turn_to(pos.z < tz and "south" or "north"); moved = fwd() end
    if moved then stuck = 0
    else
      stuck = stuck + 1
      if stuck > 8 then return false end
      if not up() then down() end                      -- go around the obstacle
    end
  end
  return true
end

------------------------------------------------------------------ scanning
-- older Advanced Peripherals: scan(); newer (0.8+): scanBlocks()
local function has_scan(_, p) return type(p.scan) == "function" or type(p.scanBlocks) == "function" end
local scanner = peripheral.find("geo_scanner", has_scan) or peripheral.find("geoScanner", has_scan)
if not scanner then
  for _, side in ipairs(peripheral.getNames()) do
    local t = peripheral.getType(side)
    if t == "geo_scanner" or t == "geoScanner" then
      print(("Geo Scanner on '%s' has no scan()/scanBlocks() - methods: %s"):format(side, table.concat(peripheral.getMethods(side) or {}, ", ")))
      print("It may be disabled in the Advanced Peripherals config. Continuing WITHOUT scanner (slow).")
    end
  end
end

local function scan()
  local r = R
  for _ = 1, 30 do
    local res, err = (scanner.scanBlocks or scanner.scan)(r)
    if res then return res end
    err = tostring(err):lower()
    if err:find("cooldown") then sleep(1)
    elseif err:find("radius") and r > 4 then r = r - 2; R = r; say("scan radius lowered to %d", r)
    elseif err:find("fuel") or err:find("energy") then
      say("scanner needs fuel/energy: %s (scanner fuel %s)", err,
        scanner.getFuelLevel and tostring(scanner.getFuelLevel()) or "?")
      refuel(turtle.getFuelLevel() + 100); sleep(2)
    else say("scan failed: %s", err); sleep(2) end
  end
  return {}
end

-- returns nearest lectern (absolute in our relative frame) and the bookshelf centre if any
local function look()
  local best, bd, sx, sy, sz, n = nil, math.huge, 0, 0, 0, 0
  for _, b in ipairs(scan()) do
    local ax, ay, az = pos.x + b.x, pos.y + b.y, pos.z + b.z  -- scanner coordinates are relative
    if TARGET[b.name] then
      local d = math.abs(b.x) + math.abs(b.y) + math.abs(b.z)
      if d < bd then best, bd = { x = ax, y = ay, z = az }, d end
    elseif HINT[b.name] then
      sx, sy, sz, n = sx + ax, sy + ay, sz + az, n + 1
    end
  end
  local shelves = n > 0 and { x = math.floor(sx / n), y = math.floor(sy / n), z = math.floor(sz / n), n = n } or nil
  return best, shelves
end

-- plain turtle: check the blocks around while moving
local function look_adjacent()
  for _, f in ipairs({ turtle.inspect, turtle.inspectUp, turtle.inspectDown }) do
    local ok, info = f()
    if ok and TARGET[info.name] then return true end
  end
  return false
end

------------------------------------------------------------------ result
local function found(l)
  local gx, gy, gz
  if gps then gx, gy, gz = gps.locate(2) end
  say("")
  say("LECTERN FOUND at %d, %d, %d (relative to the start: x east, z south, y up)", l.x, l.y, l.z)
  if gx then say("world coordinates: %d, %d, %d", gx + (l.x - pos.x), gy + (l.y - pos.y), gz + (l.z - pos.z)) end
  local f = fs.open("lectern.txt", "w")
  f.writeLine(("lectern relative to start: %d %d %d"):format(l.x, l.y, l.z))
  if gx then f.writeLine(("world: %d %d %d"):format(gx + (l.x - pos.x), gy + (l.y - pos.y), gz + (l.z - pos.z))) end
  f.close()
  say("saved to lectern.txt.  R = return to start, Q = quit here")
  while true do
    local _, key = os.pullEvent("key")
    if key == keys.r then
      say("returning..."); go_to(pos.x, 0, pos.z); go_to(0, 0, 0); turn_to(FACING); say("back at the start"); return
    elseif key == keys.q then return end
  end
end

------------------------------------------------------------------ search: square spiral
-- grid spacing = scan radius (scans overlap; R can shrink after the first scan); no scanner: 3 blocks
local function spacing() return scanner and R or 3 end
local legs = { "east", "south", "west", "north" }
say("Lectern search: %s, radius %d, %d rings, %s", scanner and "Geo Scanner" or "NO scanner (slow tunnel mode)",
  R, RINGS, DIG and "digging allowed" or "no digging")

local function check_here()
  if scanner then
    local l, shelves = look()
    if l then return l end
    if shelves then
      say("library hint: %d bookshelves around %d, %d, %d - going there", shelves.n, shelves.x, shelves.y, shelves.z)
      if go_to(shelves.x, shelves.y + 1, shelves.z) then
        local l2 = look()
        if l2 then return l2 end
      end
    end
  elseif look_adjacent() then
    return { x = pos.x, y = pos.y, z = pos.z }       -- next to it; good enough to report
  end
  return nil
end

local l = check_here()
local leg = 1
for ring = 1, RINGS * 2 do
  local len = math.ceil(ring / 2)                     -- 1,1,2,2,3,3,... grid units
  for _ = 1, len do
    if l then break end
    local d = DXZ[legs[leg]]
    local tx, tz = pos.x + d[1] * spacing(), pos.z + d[2] * spacing()
    if scanner then
      if not go_to(tx, 0, tz) then say("blocked on the way to %d, %d - skipping", tx, tz) end
      l = check_here()
    else
      turn_to(legs[leg])
      for _ = 1, spacing() do
        if not fwd() then break end
        if look_adjacent() then l = { x = pos.x, y = pos.y, z = pos.z }; break end
      end
    end
  end
  if l then break end
  leg = leg % 4 + 1
end

if l then
  if scanner then go_to(l.x, l.y + 1, l.z) end         -- stand on top of it
  found(l)
else
  say("no lectern found within %d rings - returning to the start", RINGS)
  go_to(pos.x, 0, pos.z); go_to(0, 0, 0); turn_to(FACING)
end

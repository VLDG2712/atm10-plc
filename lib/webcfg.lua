-- webcfg.lua — set up the web link without editing config.lua (saved in /web.db, wins over config.lua)
--
--   webcfg                        show the current web link settings
--   webcfg <url> <key-or-token>   connect to the webapp; use the join key from its Devices page
--                                 (the computer shows up as Pending) or a device token from "Add device"
--   webcfg off | on               switch the web link off / on (keeps the settings)
--   webcfg remote on | off        allow / refuse commands from the web (W key; chem PLC: its SETTINGS page)
--   webcfg forget                 drop the token the webapp issued (the computer asks to join again)
--   webcfg reset                  delete /web.db: config.lua decides again
-- Reboot (Ctrl+R) after a change.
local FILE = "/web.db"
local args = { ... }

local function read()
  if not fs.exists(FILE) then return {} end
  local f = fs.open(FILE, "r")
  local t = textutils.unserialize(f.readAll() or "")
  f.close()
  return type(t) == "table" and t or {}
end
local function write(t)
  local f = fs.open(FILE, "w")
  f.write(textutils.serialize(t))
  f.close()
end
local function mask(s)
  if type(s) ~= "string" then return "-" end
  if #s <= 12 then return s:sub(1, 4) .. "..." end
  return s:sub(1, 8) .. "..." .. s:sub(-4)
end
local function colour(c) if term.isColour() then term.setTextColour(c) end end

local t = read()
local a = args[1]

if a == nil then
  colour(colours.yellow); print("Web link (/web.db overrides config.lua web = {...})")
  colour(colours.white)
  print("  url      " .. tostring(t.url or "(from config.lua)"))
  print("  key      " .. mask(t.token) .. (t.token and "" or "  (from config.lua)"))
  print("  adopted  " .. (t.token_adopted and (mask(t.token_adopted) .. " for " .. tostring(t.token_url)) or "no"))
  print("  device   " .. tostring(t.name or "-") .. "  " .. tostring(t.id or ""))
  print("  enabled  " .. tostring(t.enabled ~= false))
  print("  remote   " .. (t.remote == nil and "(config default)" or (t.remote and "allowed" or "refused")))
  colour(colours.lightGrey); print("webcfg <url> <key> | off | on | remote on|off | forget | reset")
  colour(colours.white)
  return
end

if a == "off" or a == "on" then
  t.enabled = (a == "on")
  write(t)
  print("Web link " .. (t.enabled and "on" or "off") .. ". Reboot to apply.")
elseif a == "remote" then
  local v = args[2]
  if v ~= "on" and v ~= "off" then error("usage: webcfg remote on|off", 0) end
  t.remote = (v == "on")
  write(t)
  print("Web commands " .. (t.remote and "allowed" or "refused") .. ". Reboot to apply.")
elseif a == "forget" then
  t.token_adopted, t.token_url, t.id, t.name = nil, nil, nil, nil
  write(t)
  print("Forgot the adopted token. Reboot: the computer asks to join again.")
elseif a == "reset" then
  if fs.exists(FILE) then fs.delete(FILE) end
  print("Deleted " .. FILE .. ". config.lua decides again. Reboot to apply.")
else
  local url, key = a, args[2]
  if not url:match("^wss?://") then error("the url must start with ws:// or wss:// (e.g. wss://hmi.example.com/ws/plc)", 0) end
  if type(key) ~= "string" or #key < 8 then error("usage: webcfg <url> <join-key-or-device-token>", 0) end
  t.url, t.token, t.enabled = url, key, true
  if t.token_url ~= url then t.token_adopted, t.token_url = nil, nil end
  write(t)
  colour(colours.lime); print("Saved. Reboot (Ctrl+R) to connect.")
  colour(colours.white)
  if key:sub(1, 4) == "atj_" then print("Then approve this computer on the webapp's Devices page.") end
end

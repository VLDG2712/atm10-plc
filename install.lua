-- install.lua — installs or updates one atm10-plc computer role from GitHub (CC:Tweaked)
--
-- Get it onto a computer once:
--   wget https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/install.lua install
-- Then:
--   install                 list the roles
--   install <role>          install / update that role
--   install <role> --force  also overwrite config files (your settings!)
--   install <role> --ref <branch|tag|commit>
--
-- Config files (config.lua etc., marked in manifest.lua) are only written when they don't exist
-- yet, so running `install <role>` again updates the code and keeps your settings.
-- Needs the HTTP API (on by default in CC:Tweaked); raw.githubusercontent.com is a public host,
-- so the default `$private` deny rule doesn't block it.

local REPO = "VLDG2712/atm10-plc"

local args = { ... }
local role, force, ref = nil, false, "main"
local i = 1
while i <= #args do
  local a = args[i]
  if a == "--force" then
    force = true
  elseif a == "--ref" then
    i = i + 1
    ref = args[i] or error("--ref needs a value", 0)
  elseif a:sub(1, 2) == "--" then
    error("unknown option " .. a, 0)
  else
    role = a
  end
  i = i + 1
end

if not http then
  error("HTTP API is disabled (http.enabled in computercraft-server.toml)", 0)
end

local base = ("https://raw.githubusercontent.com/%s/%s/"):format(REPO, ref)

local function fetch(path)
  local res, err = http.get(base .. path, nil, true)
  if not res then
    error(("download failed: %s (%s)"):format(path, tostring(err)), 0)
  end
  local body = res.readAll()
  res.close()
  return body
end

local function colour(c)
  if term.isColour() then term.setTextColour(c) end
end

-- manifest: plain table, loaded in an empty environment
local chunk, err = load(fetch("manifest.lua"), "=manifest", "t", {})
if not chunk then error("bad manifest: " .. tostring(err), 0) end
local manifest = chunk()

if not role then
  colour(colours.yellow); print("atm10-plc roles (" .. ref .. "):")
  local names = {}
  for name in pairs(manifest.roles) do names[#names + 1] = name end
  table.sort(names)
  for _, name in ipairs(names) do
    colour(colours.cyan); write("  " .. name)
    colour(colours.lightGrey); print("  " .. manifest.roles[name].desc)
  end
  colour(colours.white); print("usage: install <role> [--force] [--ref <branch>]")
  return
end

local def = manifest.roles[role]
if not def then error("unknown role '" .. role .. "' (run 'install' to list them)", 0) end

colour(colours.yellow); print(("Installing %s from %s@%s"):format(role, REPO, ref))
local written, kept = 0, 0
local fresh_cfg = {}   -- config files written this run: the user should edit them
for _, f in ipairs(def.files) do
  local dst = "/" .. f.dst
  if f.config and fs.exists(dst) and not force then
    colour(colours.lightGrey); print("  keep  " .. f.dst .. " (config)")
    kept = kept + 1
  else
    local data = fetch(f.src)
    local dir = fs.getDir(dst)
    if dir ~= "" and not fs.exists(dir) then fs.makeDir(dir) end
    local h = fs.open(dst, "wb")
    if not h then error("can't write " .. dst, 0) end
    h.write(data)
    h.close()
    colour(colours.white); print("  write " .. f.dst)
    if f.config then fresh_cfg[#fresh_cfg + 1] = f.dst end
    written = written + 1
  end
end

colour(colours.lime)
print(("Done: %d written, %d config kept."):format(written, kept))
colour(colours.white)
if #fresh_cfg > 0 then
  print("Edit " .. table.concat(fresh_cfg, ", ") .. ", then reboot.")
else
  local has_startup = false
  for _, f in ipairs(def.files) do if f.dst == "startup.lua" then has_startup = true end end
  print(has_startup and "Reboot to run it." or "Done. Run it by name (see its README).")
end

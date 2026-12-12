-- weblink.lua — connects this computer to the atm10-plc webapp (protocol v2, see webapp/PROTOCOL.md).
-- Shared by chem-plc, fusion-plc and celestial. It never blocks the scan: only http.websocketAsync
-- plus events are used (http.post / http.websocket would swallow modem and timer events).
--
--   local web = weblink.new{ cfg = cfg.web, role = "chem-plc", name = "Chemical plant",
--                            schema = table_or_function, export = function() return state end,
--                            command = function(cmd, args, user) return ok, msg end, log = add_log }
--   every scan:          web.tick(os.clock())
--   "websocket_*" event: web.on_event(ev, a, b, c)
--   web.sys_req set:     switch outputs to a safe state, then weblink.perform(web, shell)
--
-- Where the URL and credential come from (first match wins):
--   1. /web.db, written by `webcfg <url> <key>` or when the webapp adopts this computer
--   2. web = { url = ..., token = ... } in config.lua
-- The credential is a device token (atd_...) or the webapp's join key (atj_...). With the join key the
-- computer shows up as "Pending" in the webapp; once an admin approves it, the webapp sends this
-- computer its own token, which is saved in /web.db and only ever sent to that same URL.
--
-- Old web-hmi servers (protocol v1) ignore "hello" and keep working: state is sent from the start.
local weblink = {}
weblink.VERSION = "2.0.0"
weblink.REPO = "VLDG2712/atm10-plc"

local SAVE_FILE   = "/web.db"
local IID_FILE    = "/web_iid.db"
local FW_FILE     = "/.atm10-plc.db"     -- written by install.lua: role, ref, sha, installed
local UPDATE_FILE = "/web_update.db"     -- result of the last remote update, reported once in "hello"

---------------------------------------------------------------- small helpers
local function read_tbl(path)
  if not fs.exists(path) then return nil end
  local f = fs.open(path, "r")
  if not f then return nil end
  local s = f.readAll()
  f.close()
  local t = textutils.unserialize(s or "")
  return type(t) == "table" and t or nil
end

local function write_tbl(path, t)
  local f = fs.open(path, "w")
  if not f then return false end
  f.write(textutils.serialize(t))
  f.close()
  return true
end
weblink.read_tbl, weblink.write_tbl = read_tbl, write_tbl

-- Deep copy that JSON can always take: drops functions and NaN/inf (CC would write "nan", which is not
-- JSON) and turns repeated tables into copies (textutils.serializeJSON refuses repeated tables).
local function clean(v, depth)
  local tv = type(v)
  if tv == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return nil end
    return v
  elseif tv == "string" or tv == "boolean" then
    return v
  elseif tv == "table" then
    if depth > 12 then return nil end
    local out = {}
    for k, x in pairs(v) do
      local kt = type(k)
      if kt == "string" or kt == "number" then
        local c = clean(x, depth + 1)
        if c ~= nil then out[k] = c end
      end
    end
    return out
  end
  return nil
end
weblink.clean = function(v) return clean(v, 0) end

-- "Separator water" -> "separator_water" (stable keys for history series)
function weblink.slug(s)
  s = tostring(s):lower():gsub("[^%w]+", "_"):gsub("^_+", ""):gsub("_+$", "")
  return s ~= "" and s or "x"
end

local function load_iid()
  local t = read_tbl(IID_FILE)
  if t and type(t.iid) == "string" and #t.iid >= 16 then return t.iid end
  math.randomseed(os.epoch("utc") + os.getComputerID() * 7919)
  local hex = {}
  for i = 1, 32 do hex[i] = ("%x"):format(math.random(0, 15)) end
  local iid = table.concat(hex)
  write_tbl(IID_FILE, { iid = iid })
  return iid
end

---------------------------------------------------------------- the link
-- o = { cfg, role, name, schema, export, command, log, remote_get?, remote_set? }
function weblink.new(o)
  local cfg = o.cfg or {}
  local saved = read_tbl(SAVE_FILE) or {}
  local W = {
    role = o.role, state = "off", mode = "off", err = nil, ws = nil,
    sent = 0, rx = 0, cmds = 0, seq = 0, connects = 0, fails = 0,
    last_try = -1e9, last_push = -1e9, wait = 0,
    id = saved.id, name = saved.name, identify_until = -1, sys_req = nil, now = 0,
  }
  local period  = tonumber(cfg.period) or 1
  local retry_s = tonumber(cfg.retry_s) or 10
  local refs = {}
  for _, r in ipairs(type(cfg.update_refs) == "table" and cfg.update_refs or { "main" }) do
    if type(r) == "string" and r:match("^[%w%._%-/]+$") then refs[#refs + 1] = r end
  end
  if #refs == 0 then refs[1] = "main" end
  W.refs = refs

  local function log(t) if o.log then pcall(o.log, "web: " .. t) end end
  local function save() write_tbl(SAVE_FILE, saved) end

  ------------------------------------------------------------ remote control switch (the computer decides)
  local remote_default = cfg.remote_control ~= false
  local function remote_ok()
    if o.remote_get then return o.remote_get() ~= false end
    if saved.remote == nil then return remote_default end
    return saved.remote ~= false
  end
  W.remote = remote_ok
  function W.set_remote(on)
    on = on and true or false
    if o.remote_set then
      o.remote_set(on)
    else
      saved.remote = on
      save()
      log("remote control " .. (on and "ENABLED" or "DISABLED") .. " on the computer")
    end
  end
  function W.toggle_remote() W.set_remote(not remote_ok()) end

  ------------------------------------------------------------ where to connect
  local function url() return saved.url or cfg.url end
  local function adopted_token()
    -- a token the webapp issued is only ever sent back to the URL it came from
    if saved.token_adopted and saved.token_url == url() then return saved.token_adopted end
    return nil
  end
  local function credential() return adopted_token() or saved.token or cfg.token end
  local function enabled()
    if saved.enabled == false then return false end
    if saved.url and (saved.token or adopted_token()) then return true end
    return cfg.enabled == true and type(cfg.url) == "string" and type(credential()) == "string"
  end
  W.enabled = enabled
  W.url = url

  local IID = load_iid()
  W.iid = IID
  local cur_url = nil

  ------------------------------------------------------------ sending
  local function send(tbl)
    if not W.ws then return false end
    local ok, js = pcall(textutils.serializeJSON, tbl)
    if not ok then W.err = "json: " .. tostring(js); return false end
    local ok2, err = pcall(W.ws.send, js)
    if not ok2 then W.ws, W.state, W.mode, W.err = nil, "closed", "off", tostring(err) end
    return ok2
  end

  local SYS_COMMANDS = {
    { id = "sys.identify", label = "Identify", role = "operator", group = "system",
      hint = "Shows a banner on the computer's screen and rings an attached speaker" },
    { id = "sys.reboot", label = "Reboot", role = "admin", group = "system", danger = true,
      confirm = "Reboot this computer? Its outputs switch to their safe state while it restarts." },
    { id = "sys.update", label = "Update software", role = "admin", group = "system", danger = true,
      confirm = "Install the latest code for this role and reboot? Config files are kept.",
      args = { ref = { t = "enum", values = refs } } },
  }

  local function full_schema()
    local s = o.schema
    if type(s) == "function" then
      local ok, r = pcall(s)
      s = ok and r or {}
    end
    s = clean(s or {}, 0) or {}
    s.commands = s.commands or {}
    for _, c in ipairs(SYS_COMMANDS) do s.commands[#s.commands + 1] = clean(c, 0) end
    return s
  end

  local function hello()
    local fw = read_tbl(FW_FILE) or {}
    local upd = read_tbl(UPDATE_FILE)
    if upd then fs.delete(UPDATE_FILE) end           -- reported once
    return clean({
      type = "hello", v = 2, role = o.role, name = saved.name or o.name, label = os.getComputerLabel(),
      cid = os.getComputerID(), iid = IID, period = period, remote = remote_ok(),
      fw = { lib = weblink.VERSION, role = fw.role, ref = fw.ref, sha = fw.sha, installed = fw.installed,
             last_update = upd },
      caps = { "identify", "reboot", "update", "remote" },
      schema = full_schema(),
    }, 0)
  end

  local function push_state(now)
    local ok, data = pcall(o.export)
    if not ok then W.err = "export: " .. tostring(data); return end
    data = clean(data, 0) or {}
    W.seq = W.seq + 1
    data.type, data.v, data.seq = "state", 2, W.seq
    data.remote = remote_ok()
    if W.identify_until > now then data.identify = true end
    if send(data) then W.sent = W.sent + 1 end
  end

  ------------------------------------------------------------ commands
  local function system(cmd, args)
    if cmd == "sys.identify" then
      W.identify_until = os.clock() + 15
      log("identify requested")
      return true, "identifying for 15 s"
    end
    if not remote_ok() then return false, "web control is disabled on the computer" end
    if W.sys_req then return false, "a " .. W.sys_req.action .. " is already in progress" end
    if cmd == "sys.reboot" then
      W.sys_req = { action = "reboot" }
      log("reboot requested")
      return true, "rebooting"
    elseif cmd == "sys.update" then
      local ref = args.ref or refs[1]
      local allowed = false
      for _, r in ipairs(refs) do if r == ref then allowed = true end end
      if not allowed then return false, "'" .. tostring(ref) .. "' is not in web.update_refs" end
      if not http then return false, "the HTTP API is disabled" end
      W.sys_req = { action = "update", ref = ref }
      log("update from " .. ref .. " requested")
      return true, "updating from " .. ref .. ", then rebooting"
    end
    return false, "unknown system command"
  end

  local function dispatch(m)
    W.cmds = W.cmds + 1
    local cmd, args = m.cmd, m.args
    if type(args) ~= "table" then                    -- v1 servers put the arguments next to "cmd"
      args = {}
      for k, v in pairs(m) do
        if k ~= "type" and k ~= "id" and k ~= "cmd" and k ~= "user" then args[k] = v end
      end
    end
    local ok, msg
    if type(cmd) ~= "string" then
      ok, msg = false, "bad command"
    elseif cmd:sub(1, 4) == "sys." then
      ok, msg = system(cmd, args)
    elseif not remote_ok() then
      ok, msg = false, "web control is disabled on the computer"
    elseif not o.command then
      ok, msg = false, "this computer takes no commands"
    else
      local pok, a, b = pcall(o.command, cmd, args, tostring(m.user or "web"))
      if pok then ok, msg = a, b else ok, msg = false, "error: " .. tostring(a) end
    end
    send({ type = "ack", id = m.id, ok = ok == true, msg = tostring(msg or "") })
  end

  ------------------------------------------------------------ receiving
  local function handle(raw)
    local m = textutils.unserializeJSON(raw)
    if type(m) ~= "table" then return end
    W.rx = W.rx + 1
    local t = m.type
    if t == "welcome" then
      if W.mode ~= "online" then log("online as '" .. tostring(m.name) .. "'") end
      W.mode, W.state = "online", "online"
      if m.id ~= saved.id or m.name ~= saved.name then saved.id, saved.name = m.id, m.name; save() end
      W.id, W.name = m.id, m.name
    elseif t == "pending" then
      if W.mode ~= "pending" then log("waiting for approval in the webapp") end
      W.mode, W.state = "pending", "pending"
    elseif t == "adopted" then
      if type(m.token) == "string" and #m.token >= 20 then
        saved.token_adopted, saved.token_url = m.token, cur_url
        W.using_adopted = true
      end
      saved.id, saved.name = m.id, m.name
      save()
      W.id, W.name, W.mode, W.state = m.id, m.name, "online", "online"
      W.last_push = -1e9
      log("adopted as '" .. tostring(m.name) .. "'")
    elseif t == "rename" then
      saved.name, W.name = m.name, m.name
      save()
    elseif t == "rejected" or t == "revoked" then
      W.mode = t
      log(t == "rejected" and "the webapp rejected this computer" or "removed from the webapp")
    elseif t == "cmd" then
      dispatch(m)
    end
  end

  local function connect(now)
    local u, tok = url(), credential()
    W.last_try = now
    if type(u) ~= "string" or type(tok) ~= "string" then
      W.state, W.err = "unconfigured", "no url/token (config.lua web = {...} or webcfg)"
      W.wait = 30
      return
    end
    if not (http and http.websocketAsync) then
      W.state, W.err, W.wait = "unavailable", "http/websockets disabled in computercraft-server.toml", 300
      return
    end
    W.state, W.err, cur_url = "connecting", nil, u
    W.using_adopted = (tok == adopted_token())
    local ok, res, err = pcall(http.websocketAsync, u, { Authorization = "Bearer " .. tok })
    if not ok or res == false then
      W.state, W.err = "error", tostring(ok and err or res)
      W.fails, W.wait = W.fails + 1, 60
    end
  end

  local function closed(reason, code)
    local was = W.mode
    W.ws, W.state, W.mode = nil, "closed", "off"
    W.err = reason and (tostring(reason) .. (code and (" (" .. code .. ")") or "")) or (code and ("code " .. code)) or nil
    W.wait = retry_s
    if code == 4401 then
      if W.using_adopted then
        saved.token_adopted, saved.token_url = nil, nil
        save()
        W.wait = 2
        log("saved device token was not accepted - using the configured key again")
      else
        W.state, W.wait = "denied", 60
        log("credential not accepted: " .. tostring(reason))
      end
    elseif code == 4403 then
      saved.token_adopted, saved.token_url = nil, nil
      save()
      W.state = (was == "rejected") and "rejected" or "removed"
      W.wait = (was == "rejected") and 300 or 60
    elseif code == 4409 then
      W.wait = 30
      log("replaced by a newer connection with the same token")
    elseif was == "online" then
      log("connection closed" .. (reason and (": " .. tostring(reason)) or ""))
    end
  end

  ------------------------------------------------------------ public
  function W.on_event(ev, a, b, c)
    if a ~= cur_url then return false end
    if ev == "websocket_success" then
      W.ws, W.state, W.mode, W.err = b, "hello", "hello", nil
      W.connects, W.fails, W.last_push = W.connects + 1, 0, -1e9
      send(hello())
    elseif ev == "websocket_failure" then
      W.ws, W.state, W.mode, W.err = nil, "error", "off", tostring(b)
      W.fails = W.fails + 1
      if W.fails == 1 or W.fails % 10 == 0 then log("connect failed: " .. tostring(b)) end
      W.wait = math.min(retry_s * 2 ^ math.min(W.fails - 1, 3), 120)
    elseif ev == "websocket_closed" then
      closed(b, c)
    elseif ev == "websocket_message" then
      handle(b)
    else
      return false
    end
    return true
  end

  local speaker_t = -1e9
  function W.tick(now)
    W.now = now
    if W.identify_until > now and now - speaker_t >= 1.5 then
      speaker_t = now
      local sp = peripheral.find("speaker")
      if sp then pcall(sp.playNote, "bell", 3, 18) end
    end
    if not enabled() then
      if W.ws then W.close() end
      W.state = "disabled"
      return
    end
    if W.ws then
      if W.mode == "pending" then
        if now - W.last_push >= 20 then W.last_push = now; send({ type = "ping" }) end
      elseif now - W.last_push >= period then
        W.last_push = now
        push_state(now)
      end
    elseif W.state == "connecting" then
      if now - W.last_try > 45 then W.state, W.err, W.wait = "error", "no answer", retry_s end
    elseif now - W.last_try >= W.wait then
      connect(now)
    end
  end

  function W.identifying(now) return W.identify_until > (now or os.clock()) end

  -- one line for terminals and debug pages
  function W.status()
    if W.state == "disabled" then return "web link off" end
    if W.mode == "online" then return "web online as '" .. tostring(W.name or "?") .. "'" .. (remote_ok() and "" or "  VIEW ONLY") end
    if W.mode == "pending" then return "web PENDING - approve it in the webapp (" .. IID:sub(1, 6) .. ")" end
    return "web " .. tostring(W.state) .. (W.err and (": " .. W.err) or "")
  end

  function W.close()
    if W.ws then pcall(W.ws.close) end
    W.ws, W.mode = nil, "off"
  end

  W.state = enabled() and "starting" or "disabled"
  return W
end

---------------------------------------------------------------- reboot / update (after a safe stop)
local function fetch(url, headers)
  local res, err = http.get(url, headers)
  if not res then error(tostring(err), 0) end
  local body = res.readAll()
  res.close()
  return body
end

-- Runs when web.sys_req is set and the program has switched its outputs to the safe state.
-- update: download install.lua from the requested ref, run `install <role> --ref <ref>`, reboot.
-- Config files are kept by the installer, exactly like a manual `install <role>`.
function weblink.perform(W, sh)
  local r = W and W.sys_req
  if not r then return false end
  W.close()
  term.setBackgroundColor(colors.black)
  term.setTextColor(colors.white)
  term.clear()
  term.setCursorPos(1, 1)
  if r.action == "update" then
    print("Web update: " .. tostring(W.role) .. " from " .. r.ref)
    local ok, err = pcall(function()
      local src = fetch(("https://raw.githubusercontent.com/%s/%s/install.lua"):format(weblink.REPO, r.ref))
      local f = fs.open("/install.lua", "w")
      f.write(src)
      f.close()
    end)
    if ok then
      ok = sh and sh.run("/install.lua", W.role, "--ref", r.ref) or false
      if not ok then err = "installer failed (see screen)" end
    end
    write_tbl(UPDATE_FILE, { ok = ok, ref = r.ref, t = os.epoch("utc"), err = err and tostring(err) or nil })
    if not ok then
      printError("Update failed: " .. tostring(err))
      print("Rebooting into the old version in 5 s")
      sleep(5)
    end
  end
  print("Rebooting...")
  sleep(1)
  os.reboot()
  return true
end

return weblink

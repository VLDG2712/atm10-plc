-- weblink.lua — connects the PLC to the web HMI server (async websocket, never blocks the scan)
-- Uses only *Async http calls + events: http.post/http.websocket would swallow modem/timer events.
local weblink = {}

function weblink.new(cfg, E)
  local W = { state = "off", err = nil, ws = nil, sent = 0, cmds = 0, last_try = -1e9, last_push = -1e9 }
  local url = cfg.web.url
  local headers = { Authorization = "Bearer " .. tostring(cfg.web.token) }

  if not (http and http.websocketAsync) then
    W.state, W.err = "unavailable", "http/websocket disabled in computercraft-server.toml"
    return W
  end

  local function send(tbl)
    if not W.ws then return false end
    local ok, err = pcall(W.ws.send, textutils.serializeJSON(tbl))
    if not ok then W.ws, W.state, W.err = nil, "closed", tostring(err) end
    return ok
  end

  -- call every scan
  function W.tick(now)
    if W.ws then
      if now - W.last_push >= (cfg.web.period or 1) then
        W.last_push = now
        if send(E.export()) then W.sent = W.sent + 1 end
      end
    elseif W.state ~= "connecting" and now - W.last_try >= (cfg.web.retry_s or 10) then
      W.last_try, W.state = now, "connecting"
      local ok, err = pcall(http.websocketAsync, url, headers)
      if not ok then W.state, W.err = "error", tostring(err) end
    end
  end

  local function handle(raw)
    local m = textutils.unserializeJSON(raw)
    if type(m) ~= "table" or m.type ~= "cmd" then return end
    W.cmds = W.cmds + 1
    local ok, msg = E.remote_command(m)
    send({ type = "ack", id = m.id, ok = ok, msg = msg })
  end

  -- returns true if the event was ours
  function W.on_event(ev, a, b, c)
    if a ~= url then return false end
    if ev == "websocket_success" then
      W.ws, W.state, W.err = b, "online", nil
      W.last_push = -1e9
      E.add_log("web link connected")
    elseif ev == "websocket_failure" then
      W.state, W.err = "error", tostring(b)
      E.add_log("web link failed: " .. tostring(b))
    elseif ev == "websocket_closed" then
      if W.state == "online" then E.add_log("web link closed") end
      W.ws, W.state = nil, "closed"
    elseif ev == "websocket_message" then
      handle(b)
    else
      return false
    end
    return true
  end

  function W.close()
    if W.ws then pcall(W.ws.close) end
    W.ws = nil
  end

  W.state = "starting"
  return W
end

return weblink

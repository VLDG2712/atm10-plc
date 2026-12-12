-- engine.lua — the PLC logic. No peripherals in here: plc.lua feeds inputs, hmi.lua shows state.
local engine = {}

function engine.new(cfg)
  local E = {
    cfg = cfg,
    tanks = {},            -- latest report per tag
    I = { tank = {} },     -- input image (built each scan)
    modes = {},            -- per producer: "AUTO" | "OFF" | "HAND"
    req = {}, out = {}, why = {}, state = {},   -- per producer
    fault = false, fault_text = "",
    estop_ok = true,
    stats = { scans = 0, scan_ms = 0, scan_max = 0, msgs = 0, bad = 0, unknown = {}, started = os.clock() },
    log = {},
    modes_dirty = false,
  }
  for i = 1, #cfg.producers do E.modes[i] = "AUTO" end
  E.hold = {}            -- per producer: item tag -> true while waiting for that item's stock to pile up
  for i = 1, #cfg.producers do E.hold[i] = {} end
  E.farm, E.farm_ok = nil, false
  E.uses_items = false
  for _, p in ipairs(cfg.producers) do if p.items and next(p.items) then E.uses_items = true end end   -- item farm PLC's link data (set by plc.lua before each scan)

  -- item interlock: producers with items = { S = 16 } (or { S = { min = 16, resume = 300 } }) stop when
  -- the item farm reports less than `min` of that item, and wait until it is back at `resume`
  -- (default: the farm's keep target). Without a reading: items_failsafe "run" ignores it, "stop" blocks.
  local function item_spec(spec)
    if type(spec) == "table" then return tonumber(spec.min) or 1, tonumber(spec.resume) end
    return tonumber(spec) or 1, nil
  end
  local function item_why(i, p)
    if not p.items then return nil end
    local items = E.farm_ok and type(E.farm) == "table" and E.farm.me_ok and E.farm.items or nil
    local why
    for tag, spec in pairs(p.items) do
      local min, resume = item_spec(spec)
      local it = items and items[tag]
      if type(it) ~= "table" or type(it.stock) ~= "number" then
        E.hold[i][tag] = nil
        if cfg.items_failsafe == "stop" then why = why or (tag .. ": no stock reading from the item farm") end
      else
        resume = resume or tonumber(it.target) or min
        if resume < min then resume = min end
        if it.stock < min then
          if not E.hold[i][tag] then E.add_log(("%s: %s stock %d < %d, waiting for %d"):format(p.name, tag, it.stock, min, resume)) end
          E.hold[i][tag] = resume
        elseif E.hold[i][tag] and it.stock >= resume then
          E.hold[i][tag] = nil
          E.add_log(("%s: %s stock back at %d"):format(p.name, tag, it.stock))
        end
        if E.hold[i][tag] then why = why or ("waiting for %s: %d/%d"):format(it.name or tag, it.stock, resume) end
      end
    end
    return why
  end

  -- live settings (start from config.lua, can be changed on the SETTINGS page and saved)
  function E.default_settings()
    local st = { hh = cfg.hh, stale_s = cfg.stale_s, theme = cfg.theme, low = {}, high = {},
                 remote = not (cfg.web and cfg.web.remote_control == false) }
    for i, p in ipairs(cfg.producers) do st.low[i], st.high[i] = p.low, p.high end
    return st
  end
  E.set = E.default_settings()

  local known = {}
  for _, t in ipairs(cfg.tanks) do known[t.tag] = true end

  function E.add_log(txt)
    table.insert(E.log, 1, ("%7.1f  %s"):format(os.clock() - E.stats.started, txt))
    if #E.log > 60 then table.remove(E.log) end
  end

  ---------------------------------------------------------------- inputs
  function E.on_message(msg, dist)
    if type(msg) ~= "table" or msg.proto ~= "tankplc" or type(msg.tag) ~= "string" then
      E.stats.bad = E.stats.bad + 1; return
    end
    E.stats.msgs = E.stats.msgs + 1
    if not known[msg.tag] then
      if not E.stats.unknown[msg.tag] then E.add_log("unknown tag '" .. msg.tag .. "' (not in config)") end
      E.stats.unknown[msg.tag] = (E.stats.unknown[msg.tag] or 0) + 1
    end
    local t = E.tanks[msg.tag]
    if not t then t = { count = 0 }; E.tanks[msg.tag] = t; E.add_log(msg.tag .. ": first message") end
    local was_ok = t.tx_ok
    t.level, t.amount, t.cap, t.chem = msg.level, msg.amount, msg.cap, msg.chem
    t.tx_ok, t.err, t.rx, t.seq, t.dist = msg.ok ~= false, msg.err, os.clock(), msg.seq, dist
    t.count = t.count + 1
    t.last = msg
    if was_ok ~= nil and was_ok ~= t.tx_ok then
      E.add_log(msg.tag .. (t.tx_ok and ": transmitter OK again" or (": TX FAULT " .. tostring(t.err))))
    end
  end

  local function build_tank_image(now)
    for tag, t in pairs(E.tanks) do
      local stale = (now - t.rx) >= E.set.stale_s
      local img = E.I.tank[tag] or {}
      if img.stale ~= nil and img.stale ~= stale then E.add_log(tag .. (stale and ": SIGNAL LOST" or ": signal back")) end
      img.level, img.stale, img.ok, img.age = t.level or 0, stale, t.tx_ok and not stale, now - t.rx
      E.I.tank[tag] = img
    end
  end

  function E.signal_problem(tag)
    local t = E.I.tank[tag]
    if not t then return tag .. " no signal" end
    if t.stale then return tag .. " signal lost" end
    if not t.ok then return tag .. " TX fault" end
    return nil
  end

  ---------------------------------------------------------------- commands (from HMI)
  function E.set_mode(i, mode, src)
    if E.modes[i] ~= mode then
      E.add_log(cfg.producers[i].name .. ": mode " .. E.modes[i] .. " -> " .. mode .. (src and (" (" .. src .. ")") or ""))
      E.modes[i] = mode; E.modes_dirty = true
    end
  end
  function E.all_off(src) for i = 1, #cfg.producers do E.set_mode(i, "OFF", src) end end
  local reset_req = false
  function E.reset() reset_req = true end

  ---------------------------------------------------------------- scan
  local reset_prev = false
  function E.scan(now, estop_ok, reset_in)
    local t0 = os.clock()
    E.estop_ok = estop_ok
    build_tank_image(now)

    -- E-stop latch + reset (button edge or HMI)
    if not estop_ok and not E.fault then E.fault, E.fault_text = true, "E-STOP"; E.add_log("E-STOP pressed") end
    local edge = reset_in and not reset_prev; reset_prev = reset_in
    if (edge or reset_req) and E.fault then
      if estop_ok then E.fault, E.fault_text = false, ""; E.add_log("fault reset")
      else E.add_log("reset refused: E-stop still pressed") end
    end
    reset_req = false

    for i, p in ipairs(cfg.producers) do
      local why
      local any_low, all_high, any_hh = false, true, false
      for _, tag in ipairs(p.tags) do
        why = why or E.signal_problem(tag)
        local t = E.I.tank[tag]
        if t and t.ok then
          if t.level < E.set.low[i] then any_low = true end
          if t.level <= E.set.high[i] then all_high = false end
          if t.level >= E.set.hh then any_hh = true end
        end
      end
      if why == nil then
        if any_low then E.req[i] = true elseif all_high then E.req[i] = false end
      end
      for tag, min in pairs(p.needs) do
        why = why or E.signal_problem(tag)
        if why == nil and E.I.tank[tag].level <= min then why = ("%s below %d%%"):format(tag, min * 100) end
      end
      why = why or item_why(i, p)

      local mode, run, state = E.modes[i], false, "STOP"
      if E.fault then why = E.fault_text end
      if mode == "OFF" then
        state, why = "OFF", "mode OFF"
      elseif why then
        state = "BLOCKED"
      elseif mode == "HAND" then
        if any_hh then state, why = "BLOCKED", "tank full (HH)" else run = true end
      else -- AUTO
        run = E.req[i] == true
        why = run and "filling" or "level OK"
      end
      if run then state, why = "RUN", why or "hand" end
      if (E.out[i] or false) ~= run then E.add_log(p.name .. (run and ": START" or (": stop (" .. tostring(why) .. ")"))) end
      E.out[i], E.why[i], E.state[i] = run, why, state
    end

    local ms = (os.clock() - t0) * 1000
    E.stats.scans, E.stats.scan_ms = E.stats.scans + 1, ms
    if ms > E.stats.scan_max then E.stats.scan_max = ms end
  end

  ---------------------------------------------------------------- persistence of modes
  function E.load_modes(path)
    if not fs.exists(path) then return end
    local f = fs.open(path, "r"); local data = textutils.unserialize(f.readAll()); f.close()
    if type(data) == "table" then
      for i, p in ipairs(cfg.producers) do
        local m = data[p.name]
        if m == "AUTO" or m == "OFF" or m == "HAND" then E.modes[i] = m end
      end
      E.add_log("modes loaded")
    end
  end
  function E.save_modes(path)
    local data = {}
    for i, p in ipairs(cfg.producers) do data[p.name] = E.modes[i] end
    local f = fs.open(path, "w"); f.write(textutils.serialize(data)); f.close()
    E.modes_dirty = false
  end

  ---------------------------------------------------------------- web
  local function slug(x)
    x = tostring(x):lower():gsub("[^%w]+", "_"):gsub("^_+", ""):gsub("_+$", "")
    return x
  end
  local function pct(f) return math.floor(f * 100 + 0.5) end
  local function copy_settings(st)
    local c = { hh = st.hh, stale_s = st.stale_s, theme = st.theme, remote = st.remote, low = {}, high = {} }
    for i = 1, #cfg.producers do c.low[i], c.high[i] = st.low[i], st.high[i] end
    return c
  end

  -- command from the webapp (weblink has already checked the remote-control switch); returns ok, message
  function E.remote_command(cmd, a, user)
    local src = user or "web"
    if cmd == "set_mode" then
      local i, mode = tonumber(a.machine), a.mode
      if not (i and cfg.producers[i]) then return false, "unknown machine" end
      if mode ~= "AUTO" and mode ~= "OFF" and mode ~= "HAND" then return false, "unknown mode" end
      local old = E.modes[i]
      E.set_mode(i, mode, src)
      return true, cfg.producers[i].name .. ": " .. old .. " -> " .. mode
    elseif cmd == "all_off" then
      E.all_off(src); return true, "all machines OFF"
    elseif cmd == "reset" then
      if not E.fault then return true, "no active fault" end
      if not E.estop_ok then return false, "E-stop is still active - release it first" end
      E.reset(); E.add_log("reset requested (" .. src .. ")"); return true, "fault reset"
    elseif cmd == "set_limits" then
      local i, lo, hi = tonumber(a.machine), tonumber(a.low), tonumber(a.high)
      if not (i and cfg.producers[i]) then return false, "unknown machine" end
      if not (lo and hi) then return false, "low and high are needed" end
      local st = copy_settings(E.set)
      st.low[i], st.high[i] = lo, hi
      local ok, msg = E.apply_settings(st, src)
      if not ok then return false, msg end
      if E.on_settings then E.on_settings() end
      return true, ("%s: start below %d%%, stop above %d%%"):format(cfg.producers[i].name, pct(lo), pct(hi))
    elseif cmd == "set_tuning" then
      local st = copy_settings(E.set)
      if a.hh ~= nil then st.hh = tonumber(a.hh) or -1 end
      if a.stale_s ~= nil then st.stale_s = tonumber(a.stale_s) or -1 end
      local ok, msg = E.apply_settings(st, src)
      if not ok then return false, msg end
      if E.on_settings then E.on_settings() end
      return true, ("HAND overflow stop %d%%, signal timeout %d s"):format(pct(st.hh), math.floor(st.stale_s + 0.5))
    end
    return false, "unknown command"
  end

  -- state for the webapp (JSON). Superset of protocol v1, so the old web-hmi server keeps working.
  function E.export()
    local tanks, machines, log, metrics = {}, {}, {}, {}
    for _, t in ipairs(cfg.tanks) do
      local r, img = E.tanks[t.tag], E.I.tank[t.tag]
      local status = (not r) and "NONE" or (img and img.stale) and "LOST" or (r.tx_ok and "OK" or "FAULT")
      tanks[#tanks + 1] = { tag = t.tag, name = t.name, status = status, level = r and r.level, amount = r and r.amount,
                            cap = r and r.cap, chem = r and r.chem, age = img and img.age }
      if status == "OK" and type(r.level) == "number" then metrics["tank." .. t.tag] = r.level end
    end
    for i, p in ipairs(cfg.producers) do
      local tags, needs = {}, {}
      for k, tag in ipairs(p.tags) do tags[k] = tag end
      for tag, min in pairs(p.needs) do needs[#needs + 1] = { tag = tag, min = min } end
      local items = {}
      for tag, spec in pairs(p.items or {}) do
        local min, resume = item_spec(spec)
        items[#items + 1] = { tag = tag, min = min, resume = resume, holding = E.hold[i][tag] ~= nil }
      end
      machines[#machines + 1] = { name = p.name, mode = E.modes[i], state = E.state[i] or "STOP", why = E.why[i],
                                  out = E.out[i] == true, low = E.set.low[i], high = E.set.high[i], tags = tags,
                                  needs = needs, items = items, out_ok = not (E.out_ok and E.out_ok[i] == false) }
      metrics["run." .. slug(p.name)] = E.out[i] and 1 or 0
    end
    for k = 1, math.min(30, #E.log) do log[k] = E.log[k] end
    metrics["plc.scan_ms"] = E.stats.scan_ms
    local links
    if cfg.link and cfg.link.enabled then
      local f = E.fusion
      links = { FUSION = { ok = E.fusion_ok == true, lost = f ~= nil and not E.fusion_ok,
                           state = f and f.state, rate = f and f.rate, fault = f and f.fault } }
      if E.uses_items then
        local fm = E.farm
        links.FARM = { ok = E.farm_ok == true and type(fm) == "table" and fm.me_ok == true,
                       lost = fm ~= nil and not E.farm_ok, me_ok = type(fm) == "table" and fm.me_ok or nil }
      end
    end
    return { type = "state", v = 1, tanks = tanks, machines = machines, log = log, links = links, metrics = metrics,
             plc = { fault = E.fault, fault_text = E.fault_text, estop_ok = E.estop_ok, remote = E.set.remote,
                     scan_ms = E.stats.scan_ms, scan_max = E.stats.scan_max, msgs = E.stats.msgs, bad = E.stats.bad,
                     uptime = os.clock() - E.stats.started, channel = cfg.channel, hh = E.set.hh, stale_s = E.set.stale_s } }
  end

  ---------------------------------------------------------------- settings
  -- validate + apply a settings table (fractions 0..1); returns true or false, message
  E.set_rev, E.set_by = 0, nil
  function E.apply_settings(st, src)
    for i, p in ipairs(cfg.producers) do
      local lo, hi = st.low[i], st.high[i]
      if not (lo and hi) or lo < 0.01 or hi > 0.99 or hi - lo < 0.05 then
        return false, p.name .. ": need 1% <= START < STOP <= 99%, at least 5% apart"
      end
    end
    if st.hh < 0.5 or st.hh > 0.99 then return false, "HAND overflow stop must be 50..99%" end
    if st.stale_s < 2 or st.stale_s > 60 then return false, "signal timeout must be 2..60 s" end
    if st.remote ~= E.set.remote then E.add_log("remote control " .. (st.remote and "ENABLED" or "DISABLED")) end
    local changed = {}
    for i, p in ipairs(cfg.producers) do
      if st.low[i] ~= E.set.low[i] or st.high[i] ~= E.set.high[i] then changed[#changed + 1] = p.name end
    end
    E.set = st
    E.set_rev, E.set_by = E.set_rev + 1, src
    E.add_log("settings applied" .. (#changed > 0 and (": " .. table.concat(changed, ", ")) or "") ..
              (src and (" (" .. src .. ")") or ""))
    return true, "applied and saved"
  end

  function E.load_settings(path)
    if not fs.exists(path) then return end
    local f = fs.open(path, "r"); local d = textutils.unserialize(f.readAll()); f.close()
    if type(d) ~= "table" then return end
    local st = E.default_settings()
    st.hh, st.stale_s, st.theme = d.hh or st.hh, d.stale_s or st.stale_s, d.theme or st.theme
    if d.remote ~= nil then st.remote = d.remote end
    for i, p in ipairs(cfg.producers) do
      local m = d.machines and d.machines[p.name]
      if m then st.low[i], st.high[i] = m.low or st.low[i], m.high or st.high[i] end
    end
    local ok = E.apply_settings(st)
    if not ok then E.set = E.default_settings(); E.add_log("saved settings invalid - using config.lua") end
  end

  function E.save_settings(path)
    local d = { hh = E.set.hh, stale_s = E.set.stale_s, theme = E.set.theme, remote = E.set.remote, machines = {} }
    for i, p in ipairs(cfg.producers) do d.machines[p.name] = { low = E.set.low[i], high = E.set.high[i] } end
    local f = fs.open(path, "w"); f.write(textutils.serialize(d)); f.close()
  end

  return E
end

return engine

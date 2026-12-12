-- iengine.lua — item farm PLC logic. No peripheral calls in here: farm.lua reads the ME Bridge in
-- its own coroutine and hands the readings to scan(); scan() answers with crafting requests and
-- harvester outputs. Keeps it testable in tools/ccsim.
local iengine = {}

local MODES = { AUTO = true, OFF = true }

function iengine.new(cfg)
  local E = {
    log = {}, dirty = false,
    me_ok = false, me_name = nil, me_why = "no reading yet",
    st = {},                 -- per item tag: live status
    set = {},                -- per item tag: settings (mode, target, low, batch), saved to disk
    requests = 0, refused = 0,
    stats = { scan_ms = 0, started = os.clock() },
  }

  function E.add_log(txt)
    table.insert(E.log, 1, ("%s  %s"):format(textutils.formatTime(os.time(), true), txt))
    if #E.log > 40 then table.remove(E.log) end
  end

  local function defaults(it)
    return { mode = "AUTO", target = it.target or 256, low = it.low or math.floor((it.target or 256) * 0.75),
             batch = it.batch or 64 }
  end
  for _, it in ipairs(cfg.items) do
    E.set[it.tag] = defaults(it)
    E.st[it.tag] = { state = "WAIT", why = "no reading yet", filling = false, next_try = 0, farm = false }
  end

  local function check(s)
    if not MODES[s.mode] then return false, "mode must be AUTO or OFF" end
    if type(s.target) ~= "number" or s.target < 1 or s.target ~= math.floor(s.target) then return false, "target must be a whole number >= 1" end
    if type(s.low) ~= "number" or s.low < 0 or s.low ~= math.floor(s.low) then return false, "low must be a whole number >= 0" end
    if s.low >= s.target then return false, "low must be below the target" end
    if type(s.batch) ~= "number" or s.batch < 1 or s.batch ~= math.floor(s.batch) then return false, "batch must be a whole number >= 1" end
    return true
  end

  function E.load(path)
    if not fs.exists(path) then return end
    local f = fs.open(path, "r"); local d = textutils.unserialize(f.readAll() or ""); f.close()
    if type(d) ~= "table" or type(d.set) ~= "table" then E.add_log("saved settings unreadable - using config.lua"); return end
    for tag, s in pairs(d.set) do
      if E.set[tag] and type(s) == "table" then
        local merged = {}
        for k, v in pairs(E.set[tag]) do merged[k] = v end
        for k, v in pairs(s) do merged[k] = v end
        if check(merged) then E.set[tag] = merged end
      end
    end
    E.add_log("settings loaded")
  end

  function E.save(path)
    local f = fs.open(path, "w")
    if f then f.write(textutils.serialize({ set = E.set })); f.close() end
    E.dirty = false
  end

  local function item_by_index(i)
    i = tonumber(i)
    return i and cfg.items[i] or nil
  end

  -- scan. r = { now, me_ok, me_name, me_why, items = { [tag] = { stock, essence, crafting, craftable } },
  --             results = { { tag, ok, err, count } ... } }
  -- returns { crafts = { { tag, item, count } ... }, farms = { [tag] = bool } }
  function E.scan(r)
    local t0 = os.clock()
    local now = r.now
    if r.me_ok ~= E.me_ok then
      E.add_log(r.me_ok and ("ME system online (" .. tostring(r.me_name) .. ")") or ("ME system OFFLINE: " .. tostring(r.me_why)))
    end
    E.me_ok, E.me_name, E.me_why = r.me_ok, r.me_name, r.me_why

    for _, res in ipairs(r.results or {}) do
      local st = E.st[res.tag]
      if st then
        if res.ok then
          E.requests = E.requests + 1
          st.last_job = { count = res.count, t = now }
          -- can't see running jobs on this bridge: don't ask again until retry_s, or jobs pile up
          if not st.crafting_known then st.next_try = now + (cfg.retry_s or 30) end
          E.add_log(("%s: crafting %d"):format(res.tag, res.count))
        else
          E.refused = E.refused + 1
          st.next_try = now + (cfg.retry_s or 30)
          st.refused = tostring(res.err or "refused")
          E.add_log(("%s: AE2 refused %d: %s"):format(res.tag, res.count, st.refused))
        end
      end
    end

    local out = { crafts = {}, farms = {} }
    for _, it in ipairs(cfg.items) do
      local s, st, rd = E.set[it.tag], E.st[it.tag], (r.items or {})[it.tag]
      st.stock, st.essence, st.crafting, st.craftable = nil, nil, false, nil
      if rd then
        st.stock, st.essence, st.crafting, st.craftable = rd.stock, rd.essence, rd.crafting == true, rd.craftable
        st.crafting_known = rd.crafting ~= nil
      end

      -- crafting
      if s.mode == "OFF" then
        st.state, st.why, st.filling = "OFF", nil, false
      elseif not E.me_ok or type(st.stock) ~= "number" then
        st.state, st.why = "NO ME", E.me_ok and "no reading" or tostring(E.me_why)
      else
        if st.stock < s.low then st.filling = true elseif st.stock >= s.target then st.filling = false end
        if st.crafting then
          st.state, st.why, st.refused = "CRAFTING", nil, nil
        elseif not st.filling then
          st.state, st.why, st.refused = "OK", nil, nil
        elseif st.craftable == false then
          st.state, st.why = "BLOCKED", "no AE2 pattern for " .. it.item
        elseif now < st.next_try then
          if st.refused then st.state, st.why = "BLOCKED", st.refused
          else st.state, st.why = "WAIT", "waiting for AE2 to start the job" end
        else
          local n = math.min(s.batch, s.target - st.stock)
          if n >= 1 then
            out.crafts[#out.crafts + 1] = { tag = it.tag, item = it.item, count = n }
            st.next_try = now + (cfg.gap_s or 5)
            st.state, st.why = "WAIT", ("asking AE2 for %d"):format(n)
          end
        end
      end

      -- harvester
      if it.farm then
        local on = false
        if s.mode == "AUTO" then
          local stop_at = it.farm.stop_at
          local level = it.essence and st.essence or st.stock
          if type(level) ~= "number" then
            on = st.farm                                     -- no reading: keep what it was
          elseif stop_at then
            if level >= stop_at then on = false elseif level < stop_at * 0.9 then on = true else on = st.farm end
          else
            on = st.filling                                 -- no buffer limit: farm while the stock is short
          end
        end
        if on ~= st.farm then E.add_log(("%s farm %s"):format(it.tag, on and "ON" or "OFF")) end
        st.farm = on
        out.farms[it.tag] = on
      end
    end
    E.stats.scan_ms = (os.clock() - t0) * 1000
    return out
  end

  function E.set_mode(i, mode, src)
    local it = item_by_index(i)
    if not it then return false, "unknown item" end
    if not MODES[mode] then return false, "unknown mode" end
    local old = E.set[it.tag].mode
    if old ~= mode then
      E.set[it.tag].mode = mode
      E.st[it.tag].next_try = 0
      E.dirty = true
      E.add_log(("%s: %s -> %s (%s)"):format(it.name, old, mode, src or "local"))
    end
    return true, ("%s: %s -> %s"):format(it.name, old, mode)
  end

  function E.remote_command(cmd, a, user)
    a = a or {}
    local src = user or "web"
    if cmd == "set_mode" then
      return E.set_mode(a.item, a.mode, src)
    elseif cmd == "all_off" then
      for i = 1, #cfg.items do E.set_mode(i, "OFF", src) end
      return true, "every item OFF (running AE2 jobs finish)"
    elseif cmd == "set_stock" then
      local it = item_by_index(a.item)
      if not it then return false, "unknown item" end
      local s = {}
      for k, v in pairs(E.set[it.tag]) do s[k] = v end
      if a.target ~= nil then s.target = tonumber(a.target) end
      if a.low ~= nil then s.low = tonumber(a.low) end
      if a.batch ~= nil then s.batch = tonumber(a.batch) end
      local ok, why = check(s)
      if not ok then return false, why end
      E.set[it.tag] = s
      E.st[it.tag].next_try = 0
      E.dirty = true
      E.add_log(("%s: keep %d, start below %d, batch %d (%s)"):format(it.name, s.target, s.low, s.batch, src))
      return true, ("%s: keep %d, start below %d, batch %d"):format(it.name, s.target, s.low, s.batch)
    elseif cmd == "craft" then
      local it = item_by_index(a.item)
      local n = tonumber(a.count)
      if not it then return false, "unknown item" end
      if not n or n < 1 or n ~= math.floor(n) then return false, "count must be a whole number >= 1" end
      if not E.me_ok then return false, "ME system offline" end
      E.manual = E.manual or {}
      E.manual[#E.manual + 1] = { tag = it.tag, item = it.item, count = n }
      E.add_log(("%s: manual craft %d (%s)"):format(it.name, n, src))
      return true, ("%s: asked AE2 for %d"):format(it.name, n)
    end
    return false, "unknown command"
  end

  -- manual crafts queued by the web, handed out once
  function E.take_manual()
    local m = E.manual or {}
    E.manual = nil
    return m
  end

  function E.export()
    local items, metrics, log = {}, {}, {}
    for i, it in ipairs(cfg.items) do
      local s, st = E.set[it.tag], E.st[it.tag]
      items[i] = { tag = it.tag, name = it.name, item = it.item, essence_item = it.essence,
                   mode = s.mode, target = s.target, low = s.low, batch = s.batch,
                   state = st.state, why = st.why, stock = st.stock, essence = st.essence,
                   crafting = st.crafting, craftable = st.craftable, filling = st.filling,
                   has_farm = it.farm ~= nil, farm = it.farm and st.farm or nil,
                   farm_stop = it.farm and it.farm.stop_at or nil,
                   farm_ok = it.farm and E.farm_ok and E.farm_ok[it.tag] ~= false or nil }
      if type(st.stock) == "number" then metrics["stock." .. it.tag] = st.stock end
      if type(st.essence) == "number" then metrics["essence." .. it.tag] = st.essence end
      metrics["crafting." .. it.tag] = st.crafting and 1 or 0
      if it.farm then metrics["farm." .. it.tag] = st.farm and 1 or 0 end
    end
    for k = 1, math.min(30, #E.log) do log[k] = E.log[k] end
    metrics["plc.scan_ms"] = E.stats.scan_ms
    return { type = "state", v = 1, items = items, log = log, metrics = metrics,
             me = { ok = E.me_ok, name = E.me_name, why = (not E.me_ok) and E.me_why or nil, cpu = cfg.cpu },
             plc = { scan_ms = E.stats.scan_ms, requests = E.requests, refused = E.refused,
                     uptime = os.clock() - E.stats.started, retry_s = cfg.retry_s, gap_s = cfg.gap_s } }
  end

  return E
end

return iengine

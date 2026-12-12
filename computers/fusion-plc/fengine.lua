-- fengine.lua — fusion PLC logic. No peripherals in here: fusion.lua reads the reactor and
-- feeds an input image each scan, then writes F.cmd_rate / F.laser_fire back to the hardware.
--
-- States:  OFF -> (START) -> CHARGING -> FIRING -> IGNITING -> RUNNING -> (STOP) -> STOPPING -> OFF
--          any -> FAULT (latched, RESET when the cause is gone)
local fengine = {}

local function even(x) return math.floor(x / 2 + 0.5) * 2 end
local function clamp(x, a, b) if x < a then return a elseif x > b then return b end return x end

function fengine.new(cfg)
  local F = {
    cfg = cfg,
    state = "OFF", step_t = 0,
    mode = "AUTO", hand_rate = cfg.rate.default or 10,
    target = 0, rate = 0, why = "", ready = false, ready_why = "",
    cmd_rate = nil, laser_fire = false,
    fault = false, fault_text = "", estop_ok = true,
    tanks = {}, I = { tank = {} }, R = {}, storage = nil, laser = nil,
    stats = { scans = 0, scan_ms = 0, msgs = 0, bad = 0, started = os.clock(), starts = 0 },
    log = {}, dirty = false,
    chem = nil, chem_ok = false,       -- link data from the chemical PLC
  }

  function F.add_log(txt)
    table.insert(F.log, 1, ("%7.1f  %s"):format(os.clock() - F.stats.started, txt))
    if #F.log > 60 then table.remove(F.log) end
  end

  ---------------------------------------------------------------- tank inputs (same protocol as the chem PLC)
  local wanted = { [cfg.fuel.D] = true, [cfg.fuel.T] = true }
  function F.on_tank(msg, dist)
    if type(msg) ~= "table" or msg.proto ~= "tankplc" or type(msg.tag) ~= "string" then F.stats.bad = F.stats.bad + 1; return end
    if not wanted[msg.tag] then return end                 -- other tanks belong to the chem PLC
    F.stats.msgs = F.stats.msgs + 1
    local t = F.tanks[msg.tag] or {}
    if not F.tanks[msg.tag] then F.add_log(msg.tag .. ": first message") end
    t.level, t.amount, t.cap, t.tx_ok, t.rx = msg.level, msg.amount, msg.cap, msg.ok ~= false, os.clock()
    F.tanks[msg.tag] = t
  end

  local function build_tank_image(now)
    for tag in pairs(wanted) do
      local t = F.tanks[tag]
      local img = F.I.tank[tag] or {}
      if t then
        local stale = (now - t.rx) >= cfg.stale_s
        if img.stale ~= nil and img.stale ~= stale then F.add_log(tag .. (stale and ": SIGNAL LOST" or ": signal back")) end
        img.level, img.amount, img.stale, img.ok = t.level or 0, t.amount, stale, t.tx_ok and not stale
      end
      F.I.tank[tag] = img
    end
  end

  local function fuel_problem(tag, min)
    local t = F.I.tank[tag]
    if not t or t.ok == nil then return tag .. " no signal" end
    if t.stale then return tag .. " signal lost" end
    if not t.ok then return tag .. " TX fault" end
    if min and t.level < min then return ("%s below %d%%"):format(tag, min * 100) end
    return nil
  end

  ---------------------------------------------------------------- commands (HMI, web)
  local req = {}
  function F.start(src) req.start = src or "HMI" end
  function F.stop(src) req.stop = src or "HMI" end
  function F.reset(src) req.reset = src or "HMI" end
  function F.set_mode(mode, src)
    if (mode == "AUTO" or mode == "HAND") and F.mode ~= mode then
      F.add_log("mode " .. F.mode .. " -> " .. mode .. (src and (" (" .. src .. ")") or ""))
      F.mode, F.dirty = mode, true
    end
  end
  function F.set_hand_rate(r, src)
    r = clamp(even(tonumber(r) or 0), 2, cfg.rate.max)
    if r ~= F.hand_rate then F.hand_rate, F.dirty = r, true; F.add_log("HAND rate " .. r .. (src and (" (" .. src .. ")") or "")) end
  end

  local function go(state, now, msg)
    if F.state ~= state then F.add_log(state .. (msg and (": " .. msg) or "")) end
    F.state, F.step_t = state, now
  end
  local function trip(now, text)
    if not F.fault then F.add_log("FAULT: " .. text) end
    F.fault, F.fault_text = true, text
    F.state = "FAULT"
  end

  ---------------------------------------------------------------- scan
  -- I = { now, estop_ok, reactor = {ok, ignited, plasma, case, rate, min_rate, max_plasma, max_case, ign_temp, prod},
  --       storage = 0..1 or nil, laser = 0..1 or nil, chem = link data or nil, chem_ok = bool }
  local last_ramp = -1e9
  function F.scan(I)
    local t0, now, R = os.clock(), I.now, I.reactor or {}
    F.R, F.storage, F.laser, F.chem, F.chem_ok, F.estop_ok = R, I.storage, I.laser, I.chem, I.chem_ok, I.estop_ok
    build_tank_image(now)
    F.cmd_rate, F.laser_fire = nil, false
    local minr = clamp(even(math.max(R.min_rate or 2, 2)), 2, cfg.rate.max)
    local maxr = clamp(even(cfg.rate.max), minr, 98)
    F.minr, F.maxr = minr, maxr

    -- readiness (shown while OFF, checked on START)
    local why = (not R.ok and "reactor not formed / logic adapter missing")
             or fuel_problem(cfg.fuel.D, cfg.fuel.start_min) or fuel_problem(cfg.fuel.T, cfg.fuel.start_min)
    F.ready, F.ready_why = why == nil, why or "ready - press START"

    -- faults: E-stop, lost reactor
    if not I.estop_ok then trip(now, "E-STOP") end
    if not R.ok and F.state ~= "OFF" and F.state ~= "FAULT" then trip(now, "reactor not formed / logic adapter missing") end

    if req.reset then
      if F.fault then
        if not I.estop_ok then F.add_log("reset refused: E-stop still active")
        else
          local was_estop = F.fault_text == "E-STOP"
          F.fault, F.fault_text = false, ""
          F.add_log("fault reset (" .. req.reset .. ")")
          -- after an E-stop the reaction must stay stopped: if a (possibly old) reading still says
          -- ignited, keep injection at 0 until it is out. Other faults may continue a burning reactor.
          if R.ignited then go(was_estop and "STOPPING" or "RUNNING", now) else go("OFF", now) end
        end
      end
    end
    local start_req, stop_req = req.start, req.stop
    req = {}

    if F.state == "FAULT" then
      F.cmd_rate, F.why = 0, F.fault_text                  -- no fuel = the reaction stops
    elseif stop_req and F.state ~= "OFF" then
      go("STOPPING", now, "by " .. stop_req)
    end

    local s = F.state
    if s == "OFF" then
      F.why = F.ready_why
      if R.ignited then go("RUNNING", now, "reactor already burning - taking over")
      elseif start_req then
        if F.ready then F.stats.starts = F.stats.starts + 1; F.why = "start requested"; go("CHARGING", now, "start by " .. start_req)
        else F.add_log("start refused: " .. F.ready_why) end
      end
    elseif s == "CHARGING" then
      if F.laser and F.laser < cfg.laser.min_charge then
        F.why = ("charging laser %d%%"):format(F.laser * 100)
      else F.why = "laser charged - firing"; go("FIRING", now) end
    elseif s == "FIRING" then
      F.cmd_rate = minr                                     -- fuel ready for the moment it ignites
      F.laser_fire = true
      F.why = ("heating plasma %d%% of ignition temperature"):format(math.min(100, (R.plasma or 0) / (R.ign_temp or 1e8) * 100))
      if R.ignited then go("RUNNING", now, "ignited")
      elseif (R.plasma or 0) >= (R.ign_temp or 1e8) then go("IGNITING", now)
      elseif now - F.step_t > cfg.laser.fire_timeout then trip(now, "plasma not heated - laser charged/aimed?") end
    elseif s == "IGNITING" then
      F.cmd_rate, F.why = minr, "waiting for ignition"
      if R.ignited then go("RUNNING", now, "ignited")
      elseif now - F.step_t > cfg.ignite_timeout then trip(now, "no ignition - charged Hohlraum in the controller?") end
    elseif s == "STOPPING" then
      F.cmd_rate, F.why = 0, "stopping (injection 0)"
      if not R.ignited then go("OFF", now, "reaction stopped") end
    end

    if F.state == "RUNNING" then
      if not R.ignited then
        trip(now, "reaction stopped unexpectedly (fuel?)")
        F.cmd_rate = 0
      else
        -- target rate
        local tgt, w
        if F.mode == "HAND" then
          tgt, w = F.hand_rate, "HAND rate"
        elseif F.storage then
          local band = cfg.storage_band
          local frac = clamp((band.high - F.storage) / (band.high - band.low), 0, 1)
          tgt, w = minr + frac * (maxr - minr), ("storage %d%%"):format(F.storage * 100)
        else
          tgt, w = cfg.rate.default, "no storage reading - default rate"
        end
        local fp = fuel_problem(cfg.fuel.D, cfg.fuel.low) or fuel_problem(cfg.fuel.T, cfg.fuel.low)
        if fp then tgt, w = minr, fp .. " - minimum rate" end
        -- optional absolute case limit in Kelvin (off by default). Note: Mekanism's "max" temperatures
        -- are where the reactor settles at the CURRENT rate, not limits, and the reactor can't melt down.
        if cfg.case_limit_k and R.case and R.case >= cfg.case_limit_k then
          tgt, w = math.min(tgt, F.rate - 2), "case above limit - reducing"
        end
        tgt = clamp(even(tgt), minr, maxr)
        F.target, F.why = tgt, w
        -- ramp
        -- ramp from what we commanded last; the reactor's own reading can be one I/O cycle old.
        -- Only when we take over a reactor that was already burning do we start from its reading.
        local cur = (F.rate and F.rate > 0) and F.rate or (R.rate or minr)
        if cur ~= tgt and now - last_ramp >= cfg.rate.ramp_s then
          last_ramp = now
          local step = cfg.rate.ramp_step
          cur = (tgt > cur) and math.min(cur + step, tgt) or math.max(cur - step, tgt)
        end
        F.cmd_rate = clamp(even(cur), minr, maxr)
      end
    end
    if F.state ~= "RUNNING" then F.target = F.cmd_rate or 0 end
    if F.cmd_rate then F.rate = F.cmd_rate end
    F.stats.scans = F.stats.scans + 1
    F.stats.scan_ms = (os.clock() - t0) * 1000
  end

  ---------------------------------------------------------------- night skip (celestial computer)
  -- The request is a STATE in our link data ({want, id}), not a one-off packet: it is repeated every
  -- second until the job is done, so a lost message changes nothing. A new id = a new pulse.
  F.sun = { want = false, id = nil, t_req = nil, tod = nil, peer_ok = false, warn = nil, done = 0 }
  local function hhmm(t) return ("%02d:%02d"):format(math.floor(t), math.floor((t % 1) * 60)) end
  F.hhmm = hhmm
  function F.sun_tick(now, tod, peer, peer_ok)
    local c, S = cfg.celestial, F.sun
    if not c or not c.enabled or type(tod) ~= "number" then return end
    S.tod, S.peer_ok, S.peer = tod, peer_ok, peer
    local night = tod >= c.dusk or tod < c.dawn
    if not night then
      if S.want then
        S.want, S.warn, S.done = false, nil, S.done + 1
        F.add_log("sunrise done, game time " .. hhmm(tod))
      end
      return
    end
    if not S.want then
      S.want, S.id, S.t_req, S.warn = true, tostring(os.epoch("utc")), now, nil
      F.add_log("night (" .. hhmm(tod) .. ") - asking " .. c.peer .. " for sunrise")
    elseif now - S.t_req > c.retry_s then
      if not peer_ok then S.warn = c.peer .. " link lost"
      elseif peer and peer.ack == S.id then S.warn = "pulsed but still night - manipulator power/mode?"
      elseif peer and peer.refused then S.warn = c.peer .. " refused: " .. tostring(peer.refused)
      else S.warn = "no answer from " .. c.peer end
      F.add_log("sunrise not happening: " .. S.warn .. " - asking again")
      S.id, S.t_req = tostring(os.epoch("utc")), now
    end
  end

  ---------------------------------------------------------------- persistence + link + web
  function F.save(path)
    local f = fs.open(path, "w"); f.write(textutils.serialize({ mode = F.mode, hand_rate = F.hand_rate })); f.close()
    F.dirty = false
  end
  function F.load(path)
    if not fs.exists(path) then return end
    local f = fs.open(path, "r"); local d = textutils.unserialize(f.readAll()); f.close()
    if type(d) == "table" then
      if d.mode == "AUTO" or d.mode == "HAND" then F.mode = d.mode end
      if tonumber(d.hand_rate) then F.hand_rate = clamp(even(d.hand_rate), 2, cfg.rate.max) end
    end
  end

  ---------------------------------------------------------------- webapp
  -- command from the webapp (weblink has already checked the remote-control switch); returns ok, message
  function F.remote_command(cmd, a, user)
    local src = user or "web"
    if cmd == "start" then
      if F.state ~= "OFF" then return false, "the reactor is " .. F.state end
      if not F.ready then return false, "not ready: " .. tostring(F.ready_why) end
      F.start(src); return true, "start requested"
    elseif cmd == "stop" then
      if F.state == "OFF" then return true, "the reactor is already off" end
      F.stop(src); return true, "stop requested"
    elseif cmd == "reset" then
      if not F.fault then return true, "no active fault" end
      if not F.estop_ok then return false, "E-stop is still active - release it first" end
      F.reset(src); return true, "fault reset requested"
    elseif cmd == "set_mode" then
      if a.mode ~= "AUTO" and a.mode ~= "HAND" then return false, "mode must be AUTO or HAND" end
      local old = F.mode
      F.set_mode(a.mode, src)
      return true, "rate control " .. old .. " -> " .. a.mode
    elseif cmd == "set_hand_rate" then
      local r = tonumber(a.rate)
      if not r then return false, "rate must be a number" end
      F.set_hand_rate(r, src)
      return true, "HAND rate " .. F.hand_rate
    end
    return false, "unknown command"
  end

  -- state for the webapp (JSON)
  local FUEL_NAMES = { D2 = "Deuterium", T2 = "Tritium" }
  function F.export()
    local R, fuel, log = F.R or {}, {}, {}
    local metrics = { rate = F.rate, target = F.target, plasma = R.plasma, case = R.case, prod = R.prod,
                      storage = F.storage, laser = F.laser, ignited = R.ignited and 1 or 0 }
    for _, tag in ipairs({ cfg.fuel.D, cfg.fuel.T }) do
      local t, img = F.tanks[tag], F.I.tank[tag] or {}
      local status = (not t) and "NONE" or (img.stale and "LOST") or (img.ok and "OK" or "FAULT")
      fuel[#fuel + 1] = { tag = tag, name = FUEL_NAMES[tag] or tag, status = status, level = t and t.level,
                          amount = t and t.amount, cap = t and t.cap }
      if status == "OK" then metrics["fuel." .. tag] = t.level end
    end
    for k = 1, math.min(30, #F.log) do log[k] = F.log[k] end
    local c, sun = F.chem, nil
    if cfg.celestial and cfg.celestial.enabled then
      local S, p = F.sun, F.sun.peer or {}
      sun = { want = S.want, warn = S.warn, tod = S.tod, peer = cfg.celestial.peer, peer_ok = S.peer_ok,
              done = S.done, dusk = cfg.celestial.dusk, dawn = cfg.celestial.dawn, pulses = p.pulses }
    end
    return {
      state = F.state, mode = F.mode, why = F.why, ready = F.ready, ready_why = F.ready_why,
      fault = F.fault, fault_text = F.fault_text, estop_ok = F.estop_ok,
      rate = F.rate, target = F.target, hand_rate = F.hand_rate, minr = F.minr, maxr = F.maxr, rate_max = cfg.rate.max,
      reactor = { ok = R.ok == true, ignited = R.ignited == true, plasma = R.plasma, case = R.case,
                  max_plasma = R.max_plasma, max_case = R.max_case, ign_temp = R.ign_temp, prod = R.prod,
                  min_rate = R.min_rate },
      storage = F.storage, laser = F.laser, laser_min = cfg.laser.min_charge, laser_relay = cfg.laser.relay ~= nil,
      storage_band = { low = cfg.storage_band.low, high = cfg.storage_band.high },
      fuel = fuel, fuel_start_min = cfg.fuel.start_min, fuel_low = cfg.fuel.low,
      temp_unit = cfg.temp_unit or "K",
      links = { CHEM = { ok = F.chem_ok == true, lost = c ~= nil and not F.chem_ok, fault = c and c.fault,
                         fault_text = c and c.fault_text, fuel = c and c.fuel } },
      sun = sun,
      stats = { scan_ms = F.stats.scan_ms, scans = F.stats.scans, msgs = F.stats.msgs, starts = F.stats.starts,
                uptime = os.clock() - F.stats.started },
      log = log,
      metrics = metrics,
    }
  end

  -- what the chemical PLC (and later the web page) gets every second
  function F.link_data()
    local R = F.R or {}
    return { state = F.state, mode = F.mode, ignited = R.ignited == true, rate = F.rate, target = F.target,
             plasma = R.plasma, case = R.case, prod = R.prod, storage = F.storage,
             fault = F.fault, fault_text = F.fault_text, why = F.why,
             sun = { want = F.sun.want, id = F.sun.id } }
  end

  return F
end

return fengine

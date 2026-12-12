-- hmi.lua — monitor HMI for the chemical plant PLC, built with the cc-mek-scada graphics
-- framework (MIT, Mikayla Fischler) so it matches the cc-mek-scada coordinator screens.
local core         = require("graphics.core")
local themes       = require("graphics.themes")

local DisplayBox   = require("graphics.elements.DisplayBox")
local Div          = require("graphics.elements.Div")
local MultiPane    = require("graphics.elements.MultiPane")
local Rectangle    = require("graphics.elements.Rectangle")
local TextBox      = require("graphics.elements.TextBox")

local MultiButton  = require("graphics.elements.controls.MultiButton")
local NumericSpinbox = require("graphics.elements.controls.NumericSpinbox")
local PushButton   = require("graphics.elements.controls.PushButton")
local TabBar       = require("graphics.elements.controls.TabBar")

local LED            = require("graphics.elements.indicators.LED")
local StateIndicator = require("graphics.elements.indicators.StateIndicator")
local VerticalBar    = require("graphics.elements.indicators.VerticalBar")

local cpair, border, ALIGN = core.cpair, core.border, core.ALIGN

local hmi = {}

local MIN_W, MIN_H = 79, 50          -- 4 blocks wide x 5 tall at text scale 0.5

local THEMES = {
  smooth_stone = { text = colors.black, label = colors.gray, bg = colors.lightGray, box = colors.white,
                   header = cpair(colors.white, colors.gray), palette = themes.smooth_stone.colors },
  deepslate    = { text = colors.white, label = colors.lightGray, bg = colors.black, box = colors.gray,
                   header = cpair(colors.white, colors.gray), palette = themes.deepslate.colors },
}

local MODES = { "AUTO", "OFF", "HAND" }
local MODE_IDX = { AUTO = 1, OFF = 2, HAND = 3 }
local MACHINE_STATE = { RUN = 1, STOP = 2, BLOCKED = 3, OFF = 4 }
local SIG = { OK = 1, LOST = 2, FAULT = 3, NONE = 4 }

local function fmt_amount(n)
  if type(n) ~= "number" then return "-" end
  if n >= 1e9 then return ("%.3gG"):format(n / 1e9) end
  if n >= 1e6 then return ("%.3gM"):format(n / 1e6) end
  if n >= 1e3 then return ("%.3gk"):format(n / 1e3) end
  return tostring(math.floor(n))
end

local function pad(s, n) s = tostring(s); if #s > n then return s:sub(1, n) end return s .. string.rep(" ", n - #s) end

-- build the HMI on a monitor; returns { update = fn(), handle_mouse = fn(event) } or nil, err
function hmi.new(mon, cfg, E, info)
  mon.setTextScale(0.5)
  local theme_name = E.set.theme or cfg.theme
  local th = THEMES[theme_name] or THEMES.smooth_stone
  for i = 1, #th.palette do mon.setPaletteColor(th.palette[i].c, th.palette[i].hex) end
  mon.setBackgroundColor(th.bg); mon.clear()

  local W, H = mon.getSize()
  if W < MIN_W or H < MIN_H then
    mon.setCursorPos(1, 1); mon.setTextColor(colors.red)
    mon.write(("Monitor too small: %dx%d, need %dx%d (4 wide x 5 tall)"):format(W, H, MIN_W, MIN_H))
    return nil, "monitor too small"
  end

  local text_fg  = cpair(th.text, colors._INHERIT)
  local label_fg = cpair(th.label, colors._INHERIT)
  local root = DisplayBox{window = mon, fg_bg = cpair(th.text, th.bg)}

  -- header
  local hdr = Div{parent = root, x = 1, y = 1, width = W, height = 1, fg_bg = th.header}
  TextBox{parent = hdr, x = 1, y = 1, width = W, text = "CHEMICAL PLANT  -  PROCESS PLC", alignment = ALIGN.CENTER}
  -- heartbeat: toggles every scan, so it blinks as long as the PLC loop is alive
  local hb_led = LED{parent = hdr, x = 2, y = 1, label = "RUN", colors = cpair(colors.green, colors.black)}
  local clock = TextBox{parent = hdr, x = W - 9, y = 1, width = 9, text = "", alignment = ALIGN.RIGHT}

  -- pages
  local page_div = Div{parent = root, x = 1, y = 4, width = W, height = H - 3}
  local p_over   = Div{parent = page_div, x = 1, y = 1}
  local p_debug  = Div{parent = page_div, x = 1, y = 1, hidden = true}
  local p_set    = Div{parent = page_div, x = 1, y = 1, hidden = true}
  local pane     = MultiPane{parent = page_div, x = 1, y = 1, panes = { p_over, p_debug, p_set }}
  TabBar{parent = root, x = 1, y = 2, width = W, min_width = 14, callback = pane.set_value,
         tabs = { { name = "OVERVIEW", color = text_fg }, { name = "DEBUG", color = text_fg },
                  { name = "SETTINGS", color = text_fg } },
         fg_bg = cpair(th.text, th.box)}

  ------------------------------------------------------------------ overview
  local sys = StateIndicator{parent = p_over, x = 2, y = 1, min_width = 16, value = 1, states = {
    { color = cpair(colors.black, colors.green), text = "SYSTEM OK" },
    { color = cpair(colors.white, colors.red),   text = "FAULT" },
  }}
  -- dark when OK, flashes red while the E-stop is active
  local estop_led = LED{parent = p_over, x = 20, y = 1, label = "E-STOP", colors = cpair(colors.red, colors.gray),
                        flash = true, period = core.flasher.PERIOD.BLINK_250_MS}
  local fus_led = info.link and LED{parent = p_over, x = 29, y = 1, label = "FUSION", colors = cpair(colors.green, colors.red)} or nil
  local fault_txt = TextBox{parent = p_over, x = 38, y = 1, width = 18, text = "", fg_bg = cpair(colors.red, colors._INHERIT)}
  PushButton{parent = p_over, x = W - 21, y = 1, text = "RESET", min_width = 9, callback = E.reset,
             fg_bg = cpair(colors.black, colors.yellow), active_fg_bg = cpair(colors.white, colors.gray)}
  PushButton{parent = p_over, x = W - 11, y = 1, text = "ALL OFF", min_width = 10, callback = E.all_off,
             fg_bg = cpair(colors.white, colors.red), active_fg_bg = cpair(colors.white, colors.gray)}

  -- tank box
  local nT = #cfg.tanks
  local nP = #cfg.producers
  local mach_h = 4 + nP * 2
  local tank_h = (H - 3) - 2 - mach_h - 1
  local tbox = Rectangle{parent = p_over, x = 1, y = 3, width = W, height = tank_h, border = border(1, th.box, true),
                         fg_bg = cpair(th.text, th.bg)}
  TextBox{parent = tbox, x = 1, y = 1, width = 11, text = "TANK LEVELS", fg_bg = label_fg}
  local inner_w = W - 4
  local cw = math.floor(inner_w / nT)
  local bar_h = tank_h - 2 - 6
  local T = {}
  local x0 = 1 + math.floor((inner_w - nT * cw) / 2)
  for i, t in ipairs(cfg.tanks) do
    local x = x0 + (i - 1) * cw
    local w = cw - 1
    TextBox{parent = tbox, x = x, y = 2, width = w, text = t.tag, alignment = ALIGN.CENTER, fg_bg = text_fg}
    local bw = math.max(2, w - 4)
    T[t.tag] = {
      bar = VerticalBar{parent = tbox, x = x + math.floor((w - bw) / 2), y = 3, width = bw, height = bar_h,
                        fg_bg = cpair(colors.cyan, colors.gray)},
      pct = TextBox{parent = tbox, x = x, y = 3 + bar_h, width = w, text = "--.-%", alignment = ALIGN.CENTER, fg_bg = text_fg},
      amt = TextBox{parent = tbox, x = x, y = 4 + bar_h, width = w, text = "", alignment = ALIGN.CENTER, fg_bg = label_fg},
      sig = StateIndicator{parent = tbox, x = x, y = 5 + bar_h, min_width = w, value = SIG.NONE, states = {
        { color = cpair(colors.black, colors.green),  text = "OK" },
        { color = cpair(colors.black, colors.orange), text = "LOST" },
        { color = cpair(colors.white, colors.red),    text = "FAULT" },
        { color = cpair(colors.black, colors.yellow), text = "NO SIG" },
      }},
    }
  end

  -- machine box
  local mbox = Rectangle{parent = p_over, x = 1, y = 3 + tank_h, width = W, height = mach_h, border = border(1, th.box, true),
                         fg_bg = cpair(th.text, th.bg)}
  TextBox{parent = mbox, x = 1, y = 1, width = 8, text = "MACHINES", fg_bg = label_fg}
  TextBox{parent = mbox, x = 20, y = 1, width = 5, text = "STATE", fg_bg = label_fg}
  TextBox{parent = mbox, x = 31, y = 1, width = 4, text = "MODE", fg_bg = label_fg}
  TextBox{parent = mbox, x = 53, y = 1, width = 6, text = "REASON", fg_bg = label_fg}
  local P = {}
  for i, p in ipairs(cfg.producers) do
    local y = 1 + i * 2
    TextBox{parent = mbox, x = 1, y = y, width = 18, text = p.name, fg_bg = text_fg}
    P[i] = {
      state = StateIndicator{parent = mbox, x = 20, y = y, min_width = 9, value = MACHINE_STATE.STOP, states = {
        { color = cpair(colors.black, colors.green),  text = "RUN" },
        { color = cpair(colors.white, colors.gray),   text = "STOP" },
        { color = cpair(colors.black, colors.orange), text = "BLOCKED" },
        { color = cpair(colors.black, colors.lightGray), text = "OFF" },
      }},
      mode = MultiButton{parent = mbox, x = 31, y = y, min_width = 6, default = MODE_IDX[E.modes[i]] or 1,
        callback = function(v) E.set_mode(i, MODES[v]) end,
        options = {
          { text = "AUTO", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.green) },
          { text = "OFF",  fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.white, colors.red) },
          { text = "HAND", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.yellow) },
        }},
      why = TextBox{parent = mbox, x = 53, y = y, width = W - 4 - 52, text = "", fg_bg = text_fg},
    }
  end

  ------------------------------------------------------------------ debug
  local dl = {}
  local nlines = H - 4
  for r = 1, nlines do dl[r] = TextBox{parent = p_debug, x = 2, y = r, width = W - 2, text = "", fg_bg = text_fg} end
  local function debug_lines()
    local L = {}
    local s = E.stats
    L[#L + 1] = ("PLC  ch %d   scan %.1f ms (max %.1f)   scans %d   msgs %d   bad %d   up %ds"):format(
      cfg.channel, s.scan_ms, s.scan_max, s.scans, s.msgs, s.bad, os.clock() - s.started)
    local unk = {}
    for tag, n in pairs(s.unknown) do unk[#unk + 1] = tag .. "(" .. n .. ")" end
    L[#L + 1] = "unknown tags: " .. (#unk > 0 and table.concat(unk, " ") or "none") ..
                "     monitor " .. info.monitor .. "  " .. W .. "x" .. H
    local web = info.web
    L[#L + 1] = (web and (web.status() .. "  sent " .. web.sent .. "  cmds " .. web.cmds) or "web: -") ..
                "   remote control " .. (E.set.remote and "ON" or "OFF")
    local lk = info.link
    if lk then
      local f = E.fusion
      L[#L + 1] = ("link ch %d: sent %d rx %d   FUSION %s"):format(cfg.link.channel, lk.sent, lk.rx,
        not f and "never heard" or ((E.fusion_ok and "OK" or "LOST") .. ("  %s  rate %s  %s"):format(
          tostring(f.state), tostring(f.rate), f.fault and ("FAULT " .. tostring(f.fault_text)) or tostring(f.why or ""))))
    end
    L[#L + 1] = ""
    L[#L + 1] = "TAG     LEVEL   AMOUNT    CAP      AGE   SEQ    MSGS  DIST  STATUS"
    for _, t in ipairs(cfg.tanks) do
      local r = E.tanks[t.tag]
      if not r then
        L[#L + 1] = pad(t.tag, 7) .. " (never heard - transmitter not running / wrong tag / channel?)"
      else
        local img = E.I.tank[t.tag] or {}
        L[#L + 1] = ("%s %6.1f%%  %-8s  %-7s %5.1fs %5s %6d %5s  %s"):format(pad(t.tag, 7), (r.level or 0) * 100,
          fmt_amount(r.amount), fmt_amount(r.cap), img.age or 0, tostring(r.seq or "-"), r.count,
          r.dist and ("%d"):format(r.dist) or "-",
          img.stale and "SIGNAL LOST" or (r.tx_ok and ("OK " .. tostring(r.chem or "")) or ("TX FAULT: " .. tostring(r.err))))
      end
    end
    L[#L + 1] = ""
    L[#L + 1] = "MACHINE           MODE  REQ  OUT  OUTPUT DEVICE          STATE    REASON"
    for i, p in ipairs(cfg.producers) do
      local side = p.out.side or "all"
      local r = p.out.relay
      if type(r) == "table" then r = (r[1] or "?") .. (#r > 1 and ("+" .. (#r - 1)) or "") end
      local dev = r and (r .. ":" .. side) or ("computer:" .. side)
      L[#L + 1] = ("%s %-5s %-4s %-4s %s %s %s"):format(pad(p.name, 17), E.modes[i], E.req[i] and "yes" or "no",
        E.out[i] and "ON" or "off", pad(dev .. (info.out_ok[i] == false and " MISSING" or ""), 22),
        pad(E.state[i] or "-", 8), tostring(E.why[i] or ""))
    end
    L[#L + 1] = ""
    L[#L + 1] = "EVENT LOG (newest first)"
    for _, e in ipairs(E.log) do L[#L + 1] = e end
    return L
  end


  ------------------------------------------------------------------ settings
  local arrows = cpair(th.text, th.box)
  local function pct(f) return math.floor(f * 100 + 0.5) end
  TextBox{parent = p_set, x = 2, y = 1, width = 29, text = "MACHINE SETPOINTS (AUTO mode)", fg_bg = label_fg}
  TextBox{parent = p_set, x = 24, y = 2, width = 11, text = "START below", fg_bg = label_fg}
  TextBox{parent = p_set, x = 40, y = 2, width = 10, text = "STOP above", fg_bg = label_fg}
  local SP = {}
  for i, p in ipairs(cfg.producers) do
    local y = 3 + (i - 1) * 4
    TextBox{parent = p_set, x = 2, y = y + 1, width = 20, text = p.name, fg_bg = text_fg}
    SP[i] = {
      low  = NumericSpinbox{parent = p_set, x = 27, y = y, whole_num_precision = 2, fractional_precision = 0,
                            min = 1, max = 99, default = pct(E.set.low[i]), arrow_fg_bg = arrows, fg_bg = text_fg},
      high = NumericSpinbox{parent = p_set, x = 43, y = y, whole_num_precision = 2, fractional_precision = 0,
                            min = 1, max = 99, default = pct(E.set.high[i]), arrow_fg_bg = arrows, fg_bg = text_fg},
    }
    TextBox{parent = p_set, x = 30, y = y + 1, width = 1, text = "%", fg_bg = label_fg}
    TextBox{parent = p_set, x = 46, y = y + 1, width = 1, text = "%", fg_bg = label_fg}
  end

  local gy = 3 + #cfg.producers * 4 + 1
  TextBox{parent = p_set, x = 2, y = gy, width = 7, text = "GENERAL", fg_bg = label_fg}
  TextBox{parent = p_set, x = 2, y = gy + 2, width = 24, text = "HAND overflow stop at", fg_bg = text_fg}
  local sp_hh = NumericSpinbox{parent = p_set, x = 27, y = gy + 1, whole_num_precision = 2, fractional_precision = 0,
                               min = 50, max = 99, default = pct(E.set.hh), arrow_fg_bg = arrows, fg_bg = text_fg}
  TextBox{parent = p_set, x = 30, y = gy + 2, width = 1, text = "%", fg_bg = label_fg}
  TextBox{parent = p_set, x = 2, y = gy + 6, width = 24, text = "Signal lost after", fg_bg = text_fg}
  local sp_stale = NumericSpinbox{parent = p_set, x = 27, y = gy + 5, whole_num_precision = 2, fractional_precision = 0,
                                  min = 2, max = 60, default = E.set.stale_s, arrow_fg_bg = arrows, fg_bg = text_fg}
  TextBox{parent = p_set, x = 30, y = gy + 6, width = 1, text = "s", fg_bg = label_fg}
  TextBox{parent = p_set, x = 40, y = gy + 2, width = 9, text = "HMI theme", fg_bg = text_fg}
  TextBox{parent = p_set, x = 40, y = gy + 6, width = 10, text = "Web remote", fg_bg = text_fg}
  local new_remote = E.set.remote
  local remote_btn = MultiButton{parent = p_set, x = 51, y = gy + 6, min_width = 14,
    default = E.set.remote and 1 or 2,
    callback = function(v) new_remote = (v == 1) end,
    options = {
      { text = "CONTROL", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.green) },
      { text = "VIEW ONLY", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.orange) },
    }}
  local new_theme = theme_name
  local theme_btn = MultiButton{parent = p_set, x = 51, y = gy + 2, min_width = 14,
    default = (theme_name == "deepslate") and 2 or 1,
    callback = function(v) new_theme = (v == 2) and "deepslate" or "smooth_stone" end,
    options = {
      { text = "SMOOTH STONE", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.lightGray) },
      { text = "DEEPSLATE",    fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.white, colors.gray) },
    }}

  local by = gy + 9
  local status = TextBox{parent = p_set, x = 2, y = by + 2, width = W - 3, text = "Changes take effect after APPLY.", fg_bg = label_fg}
  local function fill_from(st)
    for i in ipairs(cfg.producers) do SP[i].low.set_value(pct(st.low[i])); SP[i].high.set_value(pct(st.high[i])) end
    sp_hh.set_value(pct(st.hh)); sp_stale.set_value(st.stale_s)
    new_theme = st.theme or "smooth_stone"
    theme_btn.set_value(new_theme == "deepslate" and 2 or 1)
    new_remote = st.remote ~= false
    remote_btn.set_value(new_remote and 1 or 2)
  end
  PushButton{parent = p_set, x = 2, y = by, text = "APPLY + SAVE", min_width = 14,
    fg_bg = cpair(colors.black, colors.green), active_fg_bg = cpair(colors.white, colors.gray),
    callback = function()
      local st = { hh = sp_hh.get_value() / 100, stale_s = sp_stale.get_value(), theme = new_theme, remote = new_remote,
                   low = {}, high = {} }
      for i in ipairs(cfg.producers) do st.low[i], st.high[i] = SP[i].low.get_value() / 100, SP[i].high.get_value() / 100 end
      local ok, msg = E.apply_settings(st, "HMI")
      status.set_value((ok and "OK: " or "NOT APPLIED: ") .. msg)
      if ok then
        info.set_rev = E.set_rev
        info.save_settings()
        if new_theme ~= theme_name then info.rebuild = true end
      end
    end}
  PushButton{parent = p_set, x = 18, y = by, text = "UNDO CHANGES", min_width = 14,
    fg_bg = cpair(colors.black, colors.yellow), active_fg_bg = cpair(colors.white, colors.gray),
    callback = function() fill_from(E.set); status.set_value("Showing the active settings again.") end}
  PushButton{parent = p_set, x = 34, y = by, text = "CONFIG DEFAULTS", min_width = 17,
    fg_bg = cpair(colors.white, colors.gray), active_fg_bg = cpair(colors.black, colors.lightGray),
    callback = function() fill_from(E.default_settings()); status.set_value("Defaults from config.lua loaded - press APPLY to use them.") end}

  ------------------------------------------------------------------ update
  local last = {}
  local function set_if_changed(key, el, val)
    if last[key] ~= val then last[key] = val; el.set_value(val) end
  end

  local function update()
    set_if_changed("clock", clock, textutils.formatTime(os.time(), true))
    set_if_changed("sys", sys, E.fault and 2 or 1)
    set_if_changed("estop", estop_led, not E.estop_ok)
    if fus_led then set_if_changed("fus", fus_led, E.fusion_ok == true) end
    set_if_changed("hb", hb_led, E.stats.scans % 2 == 0)
    set_if_changed("ftxt", fault_txt, E.fault and ("FAULT: " .. E.fault_text) or "")

    for _, t in ipairs(cfg.tanks) do
      local el, r, img = T[t.tag], E.tanks[t.tag], E.I.tank[t.tag]
      local sig = (not r) and SIG.NONE or (img and img.stale) and SIG.LOST or (r.tx_ok and SIG.OK or SIG.FAULT)
      set_if_changed(t.tag .. "sig", el.sig, sig)
      if sig == SIG.OK then
        set_if_changed(t.tag .. "bar", el.bar, r.level or 0)
        set_if_changed(t.tag .. "pct", el.pct, ("%.1f%%"):format((r.level or 0) * 100))
        set_if_changed(t.tag .. "amt", el.amt, fmt_amount(r.amount) .. " mB")
      else
        set_if_changed(t.tag .. "pct", el.pct, "--.-%")
      end
    end

    for i in ipairs(cfg.producers) do
      set_if_changed("st" .. i, P[i].state, MACHINE_STATE[E.state[i]] or MACHINE_STATE.STOP)
      set_if_changed("md" .. i, P[i].mode, MODE_IDX[E.modes[i]] or 1)
      set_if_changed("why" .. i, P[i].why, tostring(E.why[i] or ""))
    end

    if info.set_rev == nil then info.set_rev = E.set_rev end
    if info.set_rev ~= E.set_rev then
      info.set_rev = E.set_rev
      fill_from(E.set)
      status.set_value("Settings changed (" .. tostring(E.set_by or "?") .. ") - showing the active values.")
    end

    if pane.get_value() == 2 then
      local L = debug_lines()
      for r = 1, nlines do set_if_changed("dbg" .. r, dl[r], (L[r] or ""):sub(1, W - 2)) end
    end
  end

  return { update = update, handle_mouse = root.handle_mouse, size = { W, H } }
end

return hmi

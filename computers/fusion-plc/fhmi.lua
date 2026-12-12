-- fhmi.lua — monitor HMI for the fusion PLC (cc-mek-scada graphics framework, same look as the chem PLC)
local core         = require("graphics.core")
local themes       = require("graphics.themes")

local DisplayBox   = require("graphics.elements.DisplayBox")
local Div          = require("graphics.elements.Div")
local MultiPane    = require("graphics.elements.MultiPane")
local Rectangle    = require("graphics.elements.Rectangle")
local TextBox      = require("graphics.elements.TextBox")

local MultiButton    = require("graphics.elements.controls.MultiButton")
local NumericSpinbox = require("graphics.elements.controls.NumericSpinbox")
local PushButton     = require("graphics.elements.controls.PushButton")
local TabBar         = require("graphics.elements.controls.TabBar")

local LED            = require("graphics.elements.indicators.LED")
local StateIndicator = require("graphics.elements.indicators.StateIndicator")
local VerticalBar    = require("graphics.elements.indicators.VerticalBar")

local cpair, border, ALIGN = core.cpair, core.border, core.ALIGN

local fhmi = {}
local MIN_W, MIN_H = 79, 38

local THEMES = {
  smooth_stone = { text = colors.black, label = colors.gray, bg = colors.lightGray, box = colors.white,
                   header = cpair(colors.white, colors.gray), palette = themes.smooth_stone.colors },
  deepslate    = { text = colors.white, label = colors.lightGray, bg = colors.black, box = colors.gray,
                   header = cpair(colors.white, colors.gray), palette = themes.deepslate.colors },
}

local STATES = { "OFF", "CHARGING", "FIRING", "IGNITING", "RUNNING", "STOPPING", "FAULT" }
local STATE_IDX = {}; for i, s in ipairs(STATES) do STATE_IDX[s] = i end

local function pad(s, n) s = tostring(s); if #s > n then return s:sub(1, n) end return s .. string.rep(" ", n - #s) end
local function num(n, unit)
  if type(n) ~= "number" then return "-" end
  local a = math.abs(n)
  if a >= 1e9 then return ("%.2fG%s"):format(n / 1e9, unit or "") end
  if a >= 1e6 then return ("%.1fM%s"):format(n / 1e6, unit or "") end
  if a >= 1e3 then return ("%.1fk%s"):format(n / 1e3, unit or "") end
  return ("%d%s"):format(math.floor(n), unit or "")
end

-- Mekanism's computer methods return Kelvin; show what the reactor GUI shows (°C by default)
local DEG = "\176"                                       -- ° in ComputerCraft's font
local function temp(k, unit)
  if type(k) ~= "number" then return "-" end
  if unit == "K" then return num(k, "K") end
  if unit == "F" then return num((k - 273.15) * 9 / 5 + 32, DEG .. "F") end
  return num(k - 273.15, DEG .. "C")
end

function fhmi.new(mon, cfg, F, info)
  local tu = cfg.temp_unit or "C"
  mon.setTextScale(0.5)
  local th = THEMES[cfg.theme] or THEMES.smooth_stone
  for i = 1, #th.palette do mon.setPaletteColor(th.palette[i].c, th.palette[i].hex) end
  mon.setBackgroundColor(th.bg); mon.clear()
  local W, H = mon.getSize()
  if W < MIN_W or H < MIN_H then
    mon.setCursorPos(1, 1); mon.setTextColor(colors.red)
    mon.write(("Monitor too small: %dx%d, need %dx%d (4 wide x 4 tall)"):format(W, H, MIN_W, MIN_H))
    return nil, "monitor too small"
  end
  local text_fg  = cpair(th.text, colors._INHERIT)
  local label_fg = cpair(th.label, colors._INHERIT)
  local root = DisplayBox{window = mon, fg_bg = cpair(th.text, th.bg)}

  -- header
  local hdr = Div{parent = root, x = 1, y = 1, width = W, height = 1, fg_bg = th.header}
  TextBox{parent = hdr, x = 1, y = 1, width = W, text = "FUSION REACTOR  -  PROCESS PLC", alignment = ALIGN.CENTER}
  local hb_led = LED{parent = hdr, x = 2, y = 1, label = "RUN", colors = cpair(colors.green, colors.black)}
  local clock = TextBox{parent = hdr, x = W - 9, y = 1, width = 9, text = "", alignment = ALIGN.RIGHT}

  local page_div = Div{parent = root, x = 1, y = 4, width = W, height = H - 3}
  local p_over  = Div{parent = page_div, x = 1, y = 1}
  local p_debug = Div{parent = page_div, x = 1, y = 1, hidden = true}
  local pane = MultiPane{parent = page_div, x = 1, y = 1, panes = { p_over, p_debug }}
  TabBar{parent = root, x = 1, y = 2, width = W, min_width = 14, callback = pane.set_value,
         tabs = { { name = "OVERVIEW", color = text_fg }, { name = "DEBUG", color = text_fg } },
         fg_bg = cpair(th.text, th.box)}

  ------------------------------------------------------------------ overview: status row
  local st = StateIndicator{parent = p_over, x = 2, y = 1, min_width = 12, value = 1, states = {
    { color = cpair(colors.white, colors.gray),    text = "OFF" },
    { color = cpair(colors.black, colors.yellow),  text = "CHARGING" },
    { color = cpair(colors.black, colors.orange),  text = "FIRING" },
    { color = cpair(colors.black, colors.orange),  text = "IGNITING" },
    { color = cpair(colors.black, colors.green),   text = "RUNNING" },
    { color = cpair(colors.black, colors.yellow),  text = "STOPPING" },
    { color = cpair(colors.white, colors.red),     text = "FAULT" },
  }}
  local estop_led = LED{parent = p_over, x = 16, y = 1, label = "E-STOP", colors = cpair(colors.red, colors.gray),
                        flash = true, period = core.flasher.PERIOD.BLINK_250_MS}
  local ign_led  = LED{parent = p_over, x = 26, y = 1, label = "IGNITED", colors = cpair(colors.green, colors.gray)}
  local link_led = LED{parent = p_over, x = 37, y = 1, label = "CHEM LINK", colors = cpair(colors.green, colors.red)}
  PushButton{parent = p_over, x = W - 30, y = 1, text = "START", min_width = 9, callback = function() F.start("HMI") end,
             fg_bg = cpair(colors.black, colors.green), active_fg_bg = cpair(colors.white, colors.gray)}
  PushButton{parent = p_over, x = W - 20, y = 1, text = "STOP", min_width = 9, callback = function() F.stop("HMI") end,
             fg_bg = cpair(colors.white, colors.red), active_fg_bg = cpair(colors.white, colors.gray)}
  PushButton{parent = p_over, x = W - 10, y = 1, text = "RESET", min_width = 9, callback = function() F.reset("HMI") end,
             fg_bg = cpair(colors.black, colors.yellow), active_fg_bg = cpair(colors.white, colors.gray)}
  local why = TextBox{parent = p_over, x = 2, y = 2, width = W - 2, text = "", fg_bg = text_fg}

  ------------------------------------------------------------------ process bars
  local ctrl_h = 9
  local bar_box_h = (H - 3) - 3 - ctrl_h - 1
  local bbox = Rectangle{parent = p_over, x = 1, y = 4, width = W, height = bar_box_h, border = border(1, th.box, true),
                         fg_bg = cpair(th.text, th.bg)}
  TextBox{parent = bbox, x = 1, y = 1, width = 7, text = "PROCESS", fg_bg = label_fg}
  local COLS = {
    { key = "plasma",  title = "PLASMA",  color = colors.orange },
    { key = "case",    title = "CASE",    color = colors.red },
    { key = "rate",    title = "INJECT",  color = colors.purple },
    { key = "storage", title = "STORAGE", color = colors.green },
    { key = "laser",   title = "LASER",   color = colors.yellow },
    { key = "D",       title = cfg.fuel.D, color = colors.cyan },
    { key = "T",       title = cfg.fuel.T, color = colors.cyan },
  }
  local inner_w = W - 4
  local cw = math.floor(inner_w / #COLS)
  local bar_h = bar_box_h - 2 - 5
  local x0 = 1 + math.floor((inner_w - #COLS * cw) / 2)
  local B = {}
  for i, c in ipairs(COLS) do
    local x, w = x0 + (i - 1) * cw, cw - 1
    TextBox{parent = bbox, x = x, y = 2, width = w, text = c.title, alignment = ALIGN.CENTER, fg_bg = text_fg}
    local bw = math.max(2, w - 4)
    B[c.key] = {
      bar = VerticalBar{parent = bbox, x = x + math.floor((w - bw) / 2), y = 3, width = bw, height = bar_h,
                        fg_bg = cpair(c.color, colors.gray)},
      v1 = TextBox{parent = bbox, x = x, y = 3 + bar_h, width = w, text = "-", alignment = ALIGN.CENTER, fg_bg = text_fg},
      v2 = TextBox{parent = bbox, x = x, y = 4 + bar_h, width = w, text = "", alignment = ALIGN.CENTER, fg_bg = label_fg},
    }
  end

  ------------------------------------------------------------------ control + fuel lines
  local cy = 4 + bar_box_h
  local half = math.floor(W / 2)
  local cbox = Rectangle{parent = p_over, x = 1, y = cy, width = half, height = ctrl_h, border = border(1, th.box, true),
                         fg_bg = cpair(th.text, th.bg)}
  TextBox{parent = cbox, x = 1, y = 1, width = 12, text = "RATE CONTROL", fg_bg = label_fg}
  MultiButton{parent = cbox, x = 1, y = 2, min_width = 6, default = (F.mode == "HAND") and 2 or 1,
    callback = function(v) F.set_mode(v == 2 and "HAND" or "AUTO", "HMI") end,
    options = {
      { text = "AUTO", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.green) },
      { text = "HAND", fg_bg = cpair(colors.black, th.box), active_fg_bg = cpair(colors.black, colors.yellow) },
    }}
  TextBox{parent = cbox, x = 18, y = 3, width = 10, text = "HAND rate", fg_bg = text_fg}
  NumericSpinbox{parent = cbox, x = 28, y = 2, whole_num_precision = 2, fractional_precision = 0,
                 min = 2, max = cfg.rate.max, default = F.hand_rate, arrow_fg_bg = cpair(th.text, th.box), fg_bg = text_fg,
                 callback = function(v) F.set_hand_rate(v, "HMI") end}
  local rate_txt = TextBox{parent = cbox, x = 1, y = 5, width = half - 4, text = "", fg_bg = text_fg}
  local prod_txt = TextBox{parent = cbox, x = 1, y = 6, width = half - 4, text = "", fg_bg = text_fg}
  local sun_txt  = TextBox{parent = cbox, x = 1, y = 7, width = half - 4, text = "", fg_bg = text_fg}

  local fbox = Rectangle{parent = p_over, x = half + 1, y = cy, width = W - half, height = ctrl_h, border = border(1, th.box, true),
                         fg_bg = cpair(th.text, th.bg)}
  TextBox{parent = fbox, x = 1, y = 1, width = 28, text = "FUEL LINES  (chemical PLC)", fg_bg = label_fg}
  local fl = {}
  for r = 1, ctrl_h - 3 do fl[r] = TextBox{parent = fbox, x = 1, y = 1 + r, width = W - half - 4, text = "", fg_bg = text_fg} end

  ------------------------------------------------------------------ debug
  local dl = {}
  local nlines = H - 4
  for r = 1, nlines do dl[r] = TextBox{parent = p_debug, x = 2, y = r, width = W - 2, text = "", fg_bg = text_fg} end

  local last = {}
  local function sv(key, el, val) if last[key] ~= val then last[key] = val; el.set_value(val) end end

  local function fuel_lines()
    local out = {}
    if not F.chem then out[1] = "no data from the chemical PLC yet" return out end
    if not F.chem_ok then out[1] = "LINK LOST - last known:" end
    for _, p in ipairs(F.chem.fuel or {}) do
      out[#out + 1] = ("%s %-8s %-5s %s"):format(pad(p.name, 18), p.state or "-", p.mode or "-", p.why or "")
    end
    if #out == 0 then out[1] = "no fuel lines configured on the chem PLC" end
    if F.chem.fault then out[#out + 1] = "chem PLC FAULT: " .. tostring(F.chem.fault_text) end
    return out
  end

  local function debug_lines()
    local L, R, s = {}, F.R or {}, F.stats
    L[#L + 1] = ("FUSION PLC  scan %.1f ms  scans %d  tank msgs %d  bad %d  starts %d  up %ds"):format(
      s.scan_ms, s.scans, s.msgs, s.bad, s.starts, os.clock() - s.started)
    L[#L + 1] = ("reactor: %s   storage: %s   laser: %s   relay: %s   monitor %s %dx%d"):format(
      info.reactor or "-", info.storage or "-", info.laser or "-", info.relay or "-", info.monitor or "-", W, H)
    L[#L + 1] = ("link ch %d: sent %d  rx %d   CHEM %s"):format(cfg.link.channel, info.link.sent, info.link.rx,
      F.chem and (F.chem_ok and "OK" or "LOST") or "never heard")
    if info.web then
      L[#L + 1] = ("%s  sent %d  cmds %d   web control %s"):format(info.web.status(), info.web.sent, info.web.cmds,
        info.web.remote() and "ON" or "OFF (W key)")
    end
    if cfg.celestial and cfg.celestial.enabled then
      local S, p = F.sun, F.sun.peer or {}
      L[#L + 1] = ("CELESTIAL %s  want %s id %s  ack %s  pulses %s  its time %s  %s"):format(S.peer_ok and "OK" or "LOST",
        tostring(S.want), tostring(S.id), tostring(p.ack), tostring(p.pulses), p.time and F.hhmm(p.time) or "-",
        S.warn or (p.refused and ("refused: " .. p.refused) or ""))
    end
    L[#L + 1] = ""
    L[#L + 1] = ("state %-9s mode %-4s  rate %d -> target %d  (min %s max %s)"):format(F.state, F.mode, F.rate or 0,
      F.target or 0, tostring(F.minr), tostring(F.maxr))
    L[#L + 1] = ("ignited %s  plasma %s  ignition %s  eq %s"):format(tostring(R.ignited), temp(R.plasma, tu),
      temp(R.ign_temp, tu), temp(R.max_plasma, tu))
    L[#L + 1] = ("case %s / eq %s   production %s FE/t   reactor min rate %s"):format(temp(R.case, tu),
      temp(R.max_case, tu), num(R.prod), tostring(R.min_rate))
    for _, tag in ipairs({ cfg.fuel.D, cfg.fuel.T }) do
      local t = F.I.tank[tag] or {}
      L[#L + 1] = ("%-4s level %s  amount %s  %s"):format(tag, t.level and ("%.1f%%"):format(t.level * 100) or "-",
        num(t.amount, " mB"), t.ok == nil and "NO SIGNAL" or (t.stale and "LOST" or (t.ok and "OK" or "TX FAULT")))
    end
    L[#L + 1] = ""
    L[#L + 1] = "EVENT LOG"
    for k = 1, nlines - #L do if F.log[k] then L[#L + 1] = F.log[k] end end
    return L
  end

  local function update()
    local R = F.R or {}
    sv("hb", hb_led, F.stats.scans % 2 == 0)
    sv("clock", clock, textutils.formatTime(os.time(), true))
    sv("st", st, STATE_IDX[F.state] or 1)
    sv("estop", estop_led, not F.estop_ok)
    sv("ign", ign_led, R.ignited == true)
    sv("link", link_led, F.chem_ok == true)
    sv("why", why, (F.fault and ("FAULT: " .. F.fault_text) or (F.why or "")):sub(1, W - 2))

    local function bar(key, frac, a, b) sv(key .. "b", B[key].bar, math.max(0, math.min(1, frac or 0)));
      sv(key .. "1", B[key].v1, a); sv(key .. "2", B[key].v2, b or "") end
    -- bars: current temperature vs. where it settles at this rate ("eq"); can go above 100 % while cooling down
    bar("plasma", R.plasma and R.max_plasma and R.plasma / R.max_plasma, temp(R.plasma, tu),
        R.max_plasma and ("eq " .. temp(R.max_plasma, tu)) or "")
    bar("case", R.case and R.max_case and R.case / R.max_case, temp(R.case, tu),
        R.max_case and ("eq " .. temp(R.max_case, tu)) or "")
    bar("rate", (F.rate or 0) / 98, tostring(F.rate or 0), "target " .. tostring(F.target or 0))
    bar("storage", F.storage, F.storage and ("%.1f%%"):format(F.storage * 100) or "-", info.storage and "" or "no port")
    bar("laser", F.laser, F.laser and ("%.0f%%"):format(F.laser * 100) or "-", info.laser and "" or "not read")
    for _, k in ipairs({ "D", "T" }) do
      local t = F.I.tank[cfg.fuel[k]] or {}
      local sig = t.ok == nil and "NO SIG" or (t.stale and "LOST" or (t.ok and "OK" or "FAULT"))
      bar(k, t.ok and t.level or 0, t.level and ("%.1f%%"):format(t.level * 100) or "--.-%", sig)
    end
    sv("rt", rate_txt, ("Injection %d  -> target %d   (%d..%d)"):format(F.rate or 0, F.target or 0, F.minr or 0, F.maxr or 0))
    sv("pt", prod_txt, "Production " .. num(R.prod) .. " FE/t")
    local S = F.sun
    local sun = "Game time " .. (S.tod and F.hhmm(S.tod) or "-")
    if cfg.celestial and cfg.celestial.enabled then
      sun = sun .. "  CELESTIAL " .. (S.peer_ok and "OK" or "LOST") ..
            (S.warn and ("  ! " .. S.warn) or (S.want and "  sunrise requested" or ("  skips " .. S.done)))
    end
    sv("sun", sun_txt, sun:sub(1, half - 4))
    local flines = fuel_lines()
    for r = 1, #fl do sv("fl" .. r, fl[r], (flines[r] or ""):sub(1, W - half - 4)) end
    local L = debug_lines()
    for r = 1, nlines do sv("dbg" .. r, dl[r], (L[r] or ""):sub(1, W - 2)) end
  end

  update()
  return { update = update, handle_mouse = root.handle_mouse }
end

return fhmi

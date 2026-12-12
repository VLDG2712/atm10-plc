-- webschema.lua — tells the webapp what this PLC is: its values (for history charts), commands,
-- alarm conditions and a generic page layout. Sent once when the web link connects (protocol v2).
-- The webapp has its own page for "fusion-plc"; the widgets below are the fallback / generic view.
return function(cfg)
  local D, T = cfg.fuel.D, cfg.fuel.T
  local alarms = {
    { id = "estop", path = "estop_ok", op = "falsy", sev = "critical", text = "E-stop pressed" },
    { id = "fault", path = "fault", op = "truthy", sev = "critical", text = "Fusion fault: {fault_text}" },
    { id = "reactor", path = "reactor.ok", op = "falsy", delay = 5, sev = "warning",
      text = "Reactor not formed or logic adapter missing" },
    { id = "fuel_signal", each = "fuel", key = "tag", path = "status", op = "in", value = { "LOST", "FAULT", "NONE" },
      delay = 10, sev = "warning", text = "{name}: no valid level signal ({status})" },
    { id = "fuel_low", each = "fuel", key = "tag", path = "level", op = "lt", value = cfg.fuel.low, hyst = 0.02,
      delay = 10, sev = "warning", text = "{name} fuel low - running at minimum rate" },
    { id = "chem_link", path = "links.CHEM.lost", op = "truthy", delay = 5, sev = "warning",
      text = "Link to the chemical PLC lost" },
  }
  if cfg.celestial and cfg.celestial.enabled then
    alarms[#alarms + 1] = { id = "sun", path = "sun.warn", op = "truthy", sev = "warning", text = "Night skip: {sun.warn}" }
  end

  return {
    title = "Fusion reactor",
    view = "fusion-plc",
    icon = "atom",
    fuel_tags = { D, T },
    metrics = {
      rate     = { label = "Injection rate", unit = "mB/t", group = "Reactor" },
      target   = { label = "Target rate", unit = "mB/t", group = "Reactor" },
      plasma   = { label = "Plasma temperature", unit = "K", kind = "temp", group = "Reactor" },
      case     = { label = "Case temperature", unit = "K", kind = "temp", group = "Reactor" },
      prod     = { label = "Power production", unit = "FE/t", group = "Power" },
      storage  = { label = "Power stored", unit = "%", scale = 100, min = 0, max = 1, group = "Power" },
      laser    = { label = "Laser charge", unit = "%", scale = 100, min = 0, max = 1, group = "Reactor" },
      ignited  = { label = "Ignited", kind = "bool", group = "Reactor" },
      ["fuel." .. D] = { label = "Deuterium", unit = "%", scale = 100, min = 0, max = 1, group = "Fuel", tag = D },
      ["fuel." .. T] = { label = "Tritium", unit = "%", scale = 100, min = 0, max = 1, group = "Fuel", tag = T },
    },
    commands = {
      { id = "start", label = "Start", role = "operator",
        confirm = "Start the reactor? A charged Hohlraum must be in the reactor controller." },
      { id = "stop", label = "Stop", role = "operator", danger = true,
        confirm = "Stop the reactor? Starting it again needs a new charged Hohlraum." },
      { id = "reset", label = "Reset fault", role = "operator" },
      { id = "set_mode", label = "Rate control", role = "operator",
        args = { mode = { t = "enum", values = { "AUTO", "HAND" } } } },
      { id = "set_hand_rate", label = "HAND rate", role = "operator",
        args = { rate = { t = "int", min = 2, max = cfg.rate.max, step = 2 } } },
    },
    alarms = alarms,
    widgets = {
      { w = "status", label = "State", path = "state", ok = "RUNNING", bad_text_path = "state" },
      { w = "status", label = "E-stop", path = "estop_ok", ok_text = "Released", bad_text = "Pressed" },
      { w = "buttons", cmds = { "start", "stop", "reset" } },
      { w = "segmented", label = "Rate control", path = "mode", cmd = "set_mode", arg = "mode", values = { "AUTO", "HAND" } },
      { w = "slider", label = "HAND rate", path = "hand_rate", cmd = "set_hand_rate", arg = "rate", min = 2,
        max = cfg.rate.max, step = 2, unit = "mB/t" },
      { w = "bar", label = "Injection rate", path = "rate", min = 0, max = 98, unit = "mB/t" },
      { w = "bar", label = "Power stored", path = "storage", unit = "%", scale = 100 },
      { w = "bar", label = "Laser charge", path = "laser", unit = "%", scale = 100 },
      { w = "tanks", label = "Fuel", path = "fuel" },
      { w = "kv", label = "Reactor", items = {
          { label = "Plasma", path = "reactor.plasma", unit = "K" },
          { label = "Case", path = "reactor.case", unit = "K" },
          { label = "Production", path = "reactor.prod", unit = "FE/t" },
          { label = "Why", path = "why" } } },
      { w = "log", label = "Event log", path = "log" },
    },
  }
end

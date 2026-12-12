-- webschema.lua — tells the webapp what this PLC is: its values (for history charts), commands,
-- alarm conditions and a generic page layout. Sent once when the web link connects (protocol v2).
-- The webapp has its own page for "chem-plc"; the widgets below are the fallback / generic view.
local function slug(x)
  x = tostring(x):lower():gsub("[^%w]+", "_"):gsub("^_+", ""):gsub("_+$", "")
  return x
end

return function(cfg)
  local metrics = {}
  for _, t in ipairs(cfg.tanks) do
    metrics["tank." .. t.tag] = { label = t.name or t.tag, unit = "%", scale = 100, min = 0, max = 1,
                                  group = "Tank levels", tag = t.tag }
  end
  for _, p in ipairs(cfg.producers) do
    metrics["run." .. slug(p.name)] = { label = p.name, kind = "bool", group = "Machines running" }
  end
  metrics["plc.scan_ms"] = { label = "Scan time", unit = "ms", digits = 2, group = "PLC" }

  local n = #cfg.producers
  local alarms = {
    { id = "estop", path = "plc.estop_ok", op = "falsy", sev = "critical", text = "E-stop pressed" },
    { id = "fault", path = "plc.fault", op = "truthy", sev = "critical", text = "PLC fault latched: {plc.fault_text}" },
    { id = "signal", each = "tanks", key = "tag", path = "status", op = "in", value = { "LOST", "FAULT", "NONE" },
      delay = 10, sev = "warning", text = "{name}: no valid level signal ({status})" },
    { id = "low", each = "tanks", key = "tag", path = "level", op = "lt", value = 0.10, hyst = 0.02, delay = 30,
      sev = "warning", text = "{name} below 10 %" },
    { id = "high", each = "tanks", key = "tag", path = "level", op = "gt", value = 0.99, hyst = 0.01, delay = 30,
      sev = "warning", text = "{name} is almost full" },
    { id = "blocked", each = "machines", key = "name", path = "state", op = "eq", value = "BLOCKED", delay = 120,
      sev = "info", text = "{name} blocked: {why}" },
    { id = "output", each = "machines", key = "name", path = "out_ok", op = "falsy", delay = 5,
      sev = "warning", text = "{name}: output relay missing" },
  }
  if cfg.link and cfg.link.enabled then
    alarms[#alarms + 1] = { id = "link", path = "links.FUSION.lost", op = "truthy", delay = 5, sev = "warning",
                            text = "Link to the fusion PLC lost" }
    alarms[#alarms + 1] = { id = "farm_link", path = "links.FARM.ok", op = "eq", value = false, delay = 15,
                            sev = "warning", text = "No item stock from the item farm (link or ME system down)" }
  end

  return {
    title = "Chemical plant",
    view = "chem-plc",
    icon = "flask",
    metrics = metrics,
    commands = {
      { id = "set_mode", label = "Machine mode", role = "operator",
        args = { machine = { t = "int", min = 1, max = n }, mode = { t = "enum", values = { "AUTO", "OFF", "HAND" } } },
        confirm_when = { mode = "HAND" },
        confirm = "HAND runs the machine regardless of tank level. It still stops at the overflow limit." },
      { id = "reset", label = "Reset fault", role = "operator" },
      { id = "all_off", label = "All machines off", role = "operator", danger = true,
        confirm = "Switch every machine to OFF?" },
      { id = "set_limits", label = "Start/stop levels", role = "operator",
        args = { machine = { t = "int", min = 1, max = n }, low = { t = "num", min = 0.01, max = 0.99 },
                 high = { t = "num", min = 0.01, max = 0.99 } } },
      { id = "set_tuning", label = "PLC tuning", role = "admin",
        args = { hh = { t = "num", min = 0.5, max = 0.99 }, stale_s = { t = "num", min = 2, max = 60 } } },
    },
    alarms = alarms,
    widgets = {
      { w = "status", label = "System", path = "plc.fault", ok = false, ok_text = "OK", bad_text_path = "plc.fault_text" },
      { w = "status", label = "E-stop", path = "plc.estop_ok", ok_text = "Released", bad_text = "Pressed" },
      { w = "buttons", cmds = { "reset", "all_off" } },
      { w = "tanks", label = "Tank levels", path = "tanks" },
      { w = "table", label = "Machines", path = "machines",
        cols = { { key = "name", label = "Machine" }, { key = "state", label = "State", kind = "badge" },
                 { key = "why", label = "Reason" } },
        row_cmd = { cmd = "set_mode", index_arg = "machine", arg = "mode", path = "mode", values = { "AUTO", "OFF", "HAND" } } },
      { w = "kv", label = "PLC", items = {
          { label = "Scan time", path = "plc.scan_ms", unit = "ms", digits = 2 },
          { label = "Tank messages", path = "plc.msgs" },
          { label = "HAND overflow stop", path = "plc.hh", unit = "%", scale = 100 },
          { label = "Signal timeout", path = "plc.stale_s", unit = "s" } } },
      { w = "log", label = "Event log", path = "log" },
    },
  }
end

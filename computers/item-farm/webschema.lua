-- webschema.lua — tells the webapp what this PLC is (protocol v2): values for history, commands,
-- alarms and a generic page. The webapp has its own page for "item-farm"; widgets are the fallback.
return function(cfg)
  local metrics, n = {}, #cfg.items
  for _, it in ipairs(cfg.items) do
    metrics["stock." .. it.tag] = { label = it.name, unit = "items", group = "Stock", tag = it.tag }
    if it.essence then
      metrics["essence." .. it.tag] = { label = it.name .. " essence", unit = "items", group = "Essence", tag = it.tag }
    end
    metrics["crafting." .. it.tag] = { label = it.name .. " crafting", kind = "bool", group = "AE2 jobs" }
    if it.farm then metrics["farm." .. it.tag] = { label = it.name .. " harvester", kind = "bool", group = "Harvesters" } end
  end
  metrics["plc.scan_ms"] = { label = "Scan time", unit = "ms", digits = 2, group = "PLC" }

  return {
    title = "Item farm",
    view = "item-farm",
    icon = "sprout",
    metrics = metrics,
    commands = {
      { id = "set_mode", label = "Item mode", role = "operator",
        args = { item = { t = "int", min = 1, max = n }, mode = { t = "enum", values = { "AUTO", "OFF" } } } },
      { id = "set_stock", label = "Stock levels", role = "operator",
        args = { item = { t = "int", min = 1, max = n }, target = { t = "int", min = 1, max = 10000000 },
                 low = { t = "int", min = 0, max = 10000000 }, batch = { t = "int", min = 1, max = 100000 } } },
      { id = "craft", label = "Craft now", role = "operator",
        args = { item = { t = "int", min = 1, max = n }, count = { t = "int", min = 1, max = 100000 } } },
      { id = "all_off", label = "All items off", role = "operator", danger = true,
        confirm = "Stop keeping every item in stock? Running AE2 jobs still finish." },
    },
    alarms = {
      { id = "me", path = "me.ok", op = "falsy", delay = 10, sev = "critical", text = "ME system offline: {me.why}" },
      { id = "blocked", each = "items", key = "tag", path = "state", op = "eq", value = "BLOCKED", delay = 60,
        sev = "warning", text = "{name}: {why}" },
      { id = "empty", each = "items", key = "tag", path = "stock", op = "lt", value = 1, delay = 30,
        sev = "warning", text = "{name}: none left in the ME system" },
      { id = "relay", each = "items", key = "tag", path = "farm_ok", op = "eq", value = false, delay = 5,
        sev = "warning", text = "{name}: harvester relay missing" },
    },
    widgets = {
      { w = "status", label = "ME system", path = "me.ok", ok_text = "Online", bad_text_path = "me.why" },
      { w = "buttons", cmds = { "all_off" } },
      { w = "table", label = "Items", path = "items",
        cols = { { key = "name", label = "Item" }, { key = "stock", label = "Stock" }, { key = "target", label = "Keep" },
                 { key = "essence", label = "Essence" }, { key = "state", label = "State", kind = "badge" },
                 { key = "why", label = "Reason" } },
        row_cmd = { cmd = "set_mode", index_arg = "item", arg = "mode", path = "mode", values = { "AUTO", "OFF" } } },
      { w = "kv", label = "PLC", items = {
          { label = "Crafting requests", path = "plc.requests" },
          { label = "Refused by AE2", path = "plc.refused" },
          { label = "Scan time", path = "plc.scan_ms", unit = "ms", digits = 2 } } },
      { w = "log", label = "Event log", path = "log" },
    },
  }
end

-- plclink.lua — cyclic data exchange between PLCs over an ender modem (PROFINET-style):
-- every PLC broadcasts a small status block each `period` seconds; a peer that stays silent
-- longer than `timeout` is reported as LINK LOST. Shared by the chemical and the fusion PLC.
local plclink = {}

-- lcfg = { channel = 4201, period = 1, timeout = 5 }, me = "CHEM" | "FUSION", log = fn(text)
function plclink.new(lcfg, me, log)
  local L = { me = me, ch = lcfg.channel, peers = {}, seq = 0, last_tx = -1e9, sent = 0, rx = 0 }
  local period, timeout = lcfg.period or 1, lcfg.timeout or 5

  -- call every scan; data = table to publish (plain values only)
  function L.tick(now, modem, data)
    if now - L.last_tx >= period then
      L.last_tx, L.seq = now, L.seq + 1
      modem.transmit(L.ch, L.ch, { proto = "plclink", v = 1, from = me, seq = L.seq, data = data })
      L.sent = L.sent + 1
    end
    for name, p in pairs(L.peers) do                       -- watchdog
      local ok = (now - p.rx) < timeout
      if p.ok ~= ok then p.ok = ok; log("link " .. name .. (ok and ": OK" or ": LOST")) end
    end
  end

  -- returns true if the message was a link message
  function L.on_message(msg, now)
    if type(msg) ~= "table" or msg.proto ~= "plclink" then return false end
    if msg.from == me or type(msg.from) ~= "string" then return true end
    local p = L.peers[msg.from]
    if not p then p = {}; L.peers[msg.from] = p end
    p.data, p.rx, p.seq = msg.data, now, msg.seq
    L.rx = L.rx + 1
    if p.ok ~= true then p.ok = true; log("link " .. msg.from .. ": OK") end
    return true
  end

  -- data, ok, age of a peer (nil if never heard)
  function L.peer(name, now)
    local p = L.peers[name]
    if not p then return nil, false, nil end
    return p.data, (now - p.rx) < timeout, now - p.rx
  end
  return L
end

return plclink

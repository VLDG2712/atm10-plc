-- mefind.lua — list items in the ME system whose ID or name contains a word, to fill in config.lua.
--   mefind sulfur        mefind essence        mefind            (no word: the 40 biggest stacks)
local word = (... or ""):lower()
local me = peripheral.find("me_bridge") or peripheral.find("meBridge")
if not me then error("no ME Bridge found (wired modem attached and turned on?)", 0) end
local list, err = me.listItems()
if type(list) ~= "table" then error("listItems failed: " .. tostring(err), 0) end
local hits = {}
for _, it in ipairs(list) do
  local id, dn = tostring(it.name or ""), tostring(it.displayName or "")
  if word == "" or id:lower():find(word, 1, true) or dn:lower():find(word, 1, true) then
    hits[#hits + 1] = { id = id, dn = dn, n = tonumber(it.count or it.amount) or 0, c = it.isCraftable }
  end
end
table.sort(hits, function(a, b) return a.n > b.n end)
local shown = 0
for _, h in ipairs(hits) do
  if word == "" and shown >= 40 then break end
  print(("%8d %s %s  (%s)"):format(h.n, h.c and "C" or " ", h.id, h.dn))
  shown = shown + 1
end
print(("%d match(es). C = AE2 has a pattern for it."):format(#hits))
-- craftable items with no stock are not in listItems; check one with: lua -> me.isItemCraftable({ name = "..." })

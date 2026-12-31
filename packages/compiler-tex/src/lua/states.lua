-- Only the pinned kernel startup code gets these observers. Keep the tables
-- local to that module. Its debug library cannot inspect closure upvalues.
local hash, concat = sha2.digest256, table.concat
local hex = {}
for i = 0, 255 do hex[string.char(i)] = string.format("%02x", i) end

-- The parser bridge authenticates the source file and line of this call.
-- Only a comment is parsed. No user bytes, executable code or log messages.
local function notify(value)
  load("--" .. value)
end

local dirty = true
local function changed()
  if not dirty then
    dirty = true
    notify("dirty")
  end
end

local ids, through, modified, sums = {}, {}, {}, {}
local function remember(i, t)
  ids[t] = i
end

-- Seven regex work arrays have 65,536 slots each. Their initial contents
-- are fixed by the format. Only a prefix through the highest written slot
-- and the current size (growth fills with zeroes) need comparison.
local function written(t, i)
  if not i then
    i = 0
  elseif i < 1 or i > #t then
    notify("invalid")
    return
  end
  if i > (through[t] or 0) then through[t] = i end
  modified[t] = true
  changed()
end

local function integers()
  for t in pairs(modified) do
    local i = ids[t]
    sums[i] = hash(i .. ":" .. #t .. ":" .. concat(t, ",", 1, through[t] or 0))
  end
  modified = {}
  local list = {}
  for _, value in pairs(sums) do list[#list + 1] = value end
  table.sort(list)
  return hash(concat(list))
end

local function objects(named, indexed)
  local list = {}
  for key, value in pairs(named) do
    list[#list + 1] = hash("n" .. value .. ":" .. key)
  end
  for key, row in pairs(indexed) do
    list[#list + 1] = hash("t" .. key)
    for index, value in pairs(row) do
      local number = string.format("%q", index)
      list[#list + 1] = hash("i" .. number .. ":" .. value .. ":" .. key)
    end
  end
  table.sort(list)
  return hash(concat(list))
end

local states = { { "l3intarray", integers } }
local function publish()
  if dirty then
    local list = {}
    for _, state in ipairs(states) do
      list[#list + 1] = state[1] .. ":" .. state[2]()
    end
    notify((hash(concat(list)):gsub(".", hex)))
    dirty = false
  end
end

local function install(named, indexed)
  states[#states + 1] = { "l3pdf", function() return objects(named, indexed) end }
  package.loaded["unitex.states"] = function()
    -- A failed read leaves the host dirty and must not break shipout.
    if not pcall(publish) then notify("invalid") end
    return true
  end
end

return { remember = remember, written = written, changed = changed, install = install }

-- Pinned modules register readers of their own local state. The engine
-- does not expose the debug library's closure inspection functions.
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
-- The member order of a font family table can itself reach TeX. Walk
-- tables in Lua's order, even when that may delay a stop. Lengths and
-- tags distinguish keys, values, types, and levels.
local function append(t, v, depth)
  if depth > 8 then error("nested state") end
  local kind = type(v)
  if kind == "table" then
    t[#t+1] = "{"
    for k,x in next,v do
      append(t,k,depth+1)
      append(t,x,depth+1)
    end
    t[#t+1] = "}"
  elseif kind == "string" then
    t[#t+1] = #v .. ":" .. v
  elseif kind == "number" then
    t[#t+1] = string.format("%q",v) .. ";"
  elseif kind == "boolean" then
    t[#t+1] = v and "T" or "F"
  else
    error("opaque state")
  end
end

-- The pinned core registers a separate writer of global_temp outside
-- the direction module. The two reviewed registrations differ by one
-- function slot. Install after registration, before the first snapshot.
local function watchReset(invalidate)
  local slot = token.create("ltj@reset@globaldefs@inner").mode
  assert(slot == 37 or slot == 38)
  local functions = lua.get_functions_table()
  local reset = assert(functions[slot])
  functions[slot] = function(...)
    invalidate()
    return reset(...)
  end
end

local function observe(name, read)
  local sum
  local function invalidate()
    sum = nil
    changed()
  end
  local setup = name == "direction"
  states[#states+1] = {name,function()
    if setup then
      watchReset(invalidate)
      setup = false
    end
    if not sum then
      local t = {}
      append(t,read(),0)
      sum = hash(concat(t))
    end
    return sum
  end}
  changed()
  return invalidate
end

package.loaded["unitex.observe"] = observe

-- The initial line-breaking dictionary is large. Each new group copies
-- its parent, then typically changes only two glue entries. Remember the
-- initial value by digest and compare every slot written since. All
-- extant levels count, including levels still selected by a box marker.
local function stack(name, levels)
  local bases, slots
  local invalidate = observe(name, function()
    if not bases then
      bases, slots = {}, {}
      for i,row in pairs(levels) do
        local t = {}
        append(t,row,0)
        bases[i], slots[i] = hash(concat(t)), {}
      end
    end
    local result = {}
    for i,row in pairs(levels) do
      local values = {}
      -- Wrapped, so a removed value still differs from the initial one.
      for k in pairs(slots[i]) do values[k] = { row[k] } end
      result[i] = {assert(bases[i]),values}
    end
    return result
  end)
  local function record(i, key, global)
    invalidate()
    if not bases then return end
    if not key then
      local keys = {}
      for k in pairs(slots[i-1]) do keys[k] = true end
      bases[i], slots[i] = bases[i-1], keys
    elseif global then
      for level in pairs(levels) do slots[level][key] = true end
    else
      slots[i][key] = true
    end
  end
  return function(...)
    if not pcall(record, ...) then notify("invalid") end
  end
end
package.loaded["unitex.stack"] = stack

local unsupported = false
package.loaded["unitex.unsupported"] = function()
  if unsupported then return end
  unsupported = true
  notify("invalid")
end

-- The language loader chooses IDs from both TeX and LuaTeX. Its
-- public table is small. Read it on every shipout, including after a
-- repeated loader call that returned an existing ID.
local function languages()
  local ids = {}
  for name, object in pairs(polyglossia.newloader_loaded_languages) do
    ids[name] = lang.id(object)
  end
  local t = {}
  append(t, {ids, rawget(luatexbase.attributes, "polyglossia_punct")}, 0)
  return hash(concat(t))
end

local base
local function publish()
  if not dirty and not polyglossia then return end
  if dirty then
    local list = {}
    for _, state in ipairs(states) do
      list[#list + 1] = state[1] .. ":" .. state[2]()
    end
    base = hash(concat(list))
    dirty = false
  end
  local value = polyglossia and hash(base .. languages()) or base
  notify((value:gsub(".", hex)))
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

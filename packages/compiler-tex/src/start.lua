-- Loads the engine's own page-list files, whatever a document has of that name.
-- This runs twice. Before the document class, it starts to look at saved boxes,
-- because a list needs all that its page uses. At the text, it starts the pages.
-- What all strings share remembers this, as a document does not clear it by accident.
local folder = "/unitex/"
local strings = getmetatable("")
local isInText = strings["unitex.started"] == true
strings["unitex.started"] = true
if isInText then
  -- The host says here whether anybody wants the PDF of this run.
  local file = io.open(folder .. "draft")
  if file then
    if file:read("*a") == "1" then tex.draftmode = 1 end
    file:close()
  end
end
local own = {
  ["pages.lua"] = true,
  ["page-list.lua"] = true,
  ["page-list-walk.lua"] = true,
  ["page-list-fonts.lua"] = true,
  ["page-list-drawings.lua"] = true,
}
local run, find = dofile, kpse.find_file
dofile = function(name)
  return run(own[name] and folder .. name or name)
end
kpse.find_file = function(name, ...)
  if own[name] then return folder .. name end
  return find(name, ...)
end
dofile(isInText and "pages.lua" or "page-list.lua")
dofile, kpse.find_file = run, find
local states = isInText and package.loaded["unitex.states"]
if states then
  luatexbase.add_to_callback("pre_shipout_filter", states, "unitex.states")
end

-- The bundle has caches for Latin Modern Roman at 9, 10 and 12 points.
-- Fill in the one for footnotes before reading the project. Loading the
-- font data does not select a font or allocate a TeX font number.
if not isInText then
  fonts.handlers.otf.load("/texmf-dist/fonts/opentype/public/lm/lmroman8-regular.otf")
  os.remove("/var/lib/texmf/luatex-cache/generic/fonts/otl/lmroman8-regular.lua")
end

-- Loads the engine's own page-list files, whatever a document has of that name.
local folder = "/unitex/"
-- The host says here whether anybody wants the PDF of this run.
local file = io.open(folder .. "draft")
if file then
  if file:read("*a") == "1" then tex.draftmode = 1 end
  file:close()
end
local own = {
  ["pages.lua"] = true,
  ["page-list.lua"] = true,
  ["page-list-walk.lua"] = true,
  ["page-list-fonts.lua"] = true,
}
local run, find = dofile, kpse.find_file
dofile = function(name)
  return run(own[name] and folder .. name or name)
end
kpse.find_file = function(name, ...)
  if own[name] then return folder .. name end
  return find(name, ...)
end
dofile("pages.lua")
dofile, kpse.find_file = run, find
local states = package.loaded["unitex.states"]
if states then
  luatexbase.add_to_callback("pre_shipout_filter", states, "unitex.states")
end

-- SPDX-License-Identifier: MIT
-- Pictures in the list of a page: image files, saved boxes, and PDF operators such as
-- those of TikZ. The list has the operators as they are. What they mean, and which ones a
-- viewer knows, is in packages/compiler-api/src/display-list/operators.ts.
--
-- A list is complete in itself. It has no number that another run could give to something
-- else: an image is named by its file, a saved box is there with all it draws wherever it
-- is used, and so is what a name in the operators stands for, such as /pgf@ca0.5.
local pack, concat = string.pack, table.concat

-- A box that is used often can be large, and it can have others in it. A reader takes no
-- list above this, so a larger one only has to say that something is missing.
local MAX_BYTES = 1024 * 1024
-- How an operator starts from TeX's position. The numbers are LuaTeX's.
local AT_POSITION, IN_TEXT = 0, 4
-- PDF image with the visible part of its page, which is what viewers show.
local CROP_BOX = 2

return function(State)

local images, forms = {}, {}
-- Forms do not start with the colours that LuaTeX says they do if an earlier one has left
-- some of its own behind.
local are_forms_clean = true

function State:unknown(kind, detail)
  self:emit({ "u", kind, detail })
  self:flag(kind, detail)
end

-- PDF operators. LuaTeX moves to the position of only some of them, and the position says
-- nothing about the others.
function State:literal(mode, data, x, y)
  if type(data) ~= "string" or type(mode) ~= "number" or mode < 0 or mode > IN_TEXT then
    return self:unknown("literal")
  end
  if mode ~= AT_POSITION then x, y = 0, 0 end
  local open = self.open
  if not open or open.mode ~= mode or open.x ~= x or open.y ~= y then
    self:bin_flush_run()
    open = { mode = mode, x = x, y = y }
    self.open = open
  end
  open[#open + 1] = data
end

-- TikZ writes one operator at a time. Those at the same place are one record.
function State:flush_literal()
  local open = self.open
  self.open = nil
  local data = concat(open, "\n")
  if data:find("/", 1, true) then
    for name in data:gmatch("/(%S+)%s+gs") do self:resource("ExtGState", name) end
    for name in data:gmatch("/(%S+)%s+sh") do self:resource("Shading", name) end
  end
  self:bin_rec(0x29, pack("<Bi4i4", open.mode, open.x, open.y) .. data)
end

-- PGF keeps the resources of pages in macros until the document ends. Until then the PDF
-- has only the number of the object that they will be in.
local late = {
  ExtGState = { "pgf@sys@pdf@extgs@objnum", "pgf@sys@pgf@resource@list@extgs" },
}
-- What a macro without parameters stands for. TeX shows it with an arrow in front.
local function meaning(name)
  local text = tex.host_macro(name)
  return text and text:match("^%->(.*)$")
end
local function late_dictionary(kind, number)
  local names = late[kind]
  if not names or meaning(names[1]) ~= number then return nil end
  return meaning(names[2])
end

local function definition(dictionary, name)
  local at = 1
  while true do
    local _, last = dictionary:find("/" .. name, at, true)
    if not last then return nil end
    local text = dictionary:match("^%s*(%b<>)", last + 1)
    if text then return text end
    at = last + 1
  end
end

-- Says what a name in the operators stands for, once. Without it a reader does not know the
-- operator.
function State:resource(kind, name)
  local key = kind .. "/" .. name
  if self.known[key] then return end
  self.known[key] = true
  local all = self.resources
  if not all then
    all = tex.host_page()
    self.resources = all
  end
  local at, text = 1, nil
  while not text do
    local _, last = all:find("/" .. kind, at, true)
    if not last then return end
    at = last + 1
    local own, number = all:match("^%s*(%b<>)", at), all:match("^%s*(%d+)%s+0%s+R", at)
    own = own or number and late_dictionary(kind, number)
    text = own and definition(own, name)
  end
  if #text > 65535 then return end
  self:bin_rec(0x2A, pack("<s2s2s2", kind, name, text))
  -- A soft mask is a form.
  local mask = text:match("/G%s+(%d+)%s+0%s+R")
  if mask then self:form(1, tonumber(mask), 0, 0, 0, 0) end
end

-- A saved box. `use` is 0 for one on the page and 1 for the mask of the resource before it.
-- Its place is the top left corner, and it is stretched to the size.
function State:form(use, index, x, y, w, h)
  local form = forms[index]
  if not form then return self:unknown("form") end
  self.size = self.size + #form.bytes
  if self.size > MAX_BYTES then return self:unknown("form_size") end
  self:bin_rec(0x2B, pack("<Bi4i4i4i4i4i4i4s2", use, x, y, w, h, form.width, form.height, form.margin, form.attributes))
  self.buf[#self.buf + 1] = form.bytes
  self:bin_rec(0x2C, "")
  for f, descriptor in pairs(form.fonts) do self.fonts[f] = descriptor end
  for kind, value in pairs(form.flags) do self.flags[kind] = value end
  self.glyphs = self.glyphs + form.glyphs
  self.images = self.images + form.images
end

-- With other attributes, such as a mask or an own range of colours, the file alone does not
-- say how an image looks. LuaTeX itself gives a page of a PDF the group of that page. A viewer
-- draws each image on its own first, which is what a group says.
local function is_plain(attributes)
  local rest = attributes:gsub("/Interpolate%s+false", ""):gsub("/Group%s*(%b<>)", function(group)
    if group:find("/K%s+true") then return nil end
    return ""
  end)
  return not rest:find("%S")
end

function State:image(index, x, y, w, h, transform)
  self.images = self.images + 1
  local image = images[index]
  if not image then
    local path, page, kind, box, attributes, is_changed = tex.host_image(index)
    local is_known = path and kind ~= "other" and not is_changed
      and (kind ~= "pdf" or box == CROP_BOX)
      and is_plain(attributes)
    image = { path = path, page = page, is_known = is_known }
    images[index] = image
  end
  if not image.is_known or (transform or 0) ~= 0 then return self:unknown("image") end
  self:bin_rec(0x2D, pack("<i4i4i4i4I4s2", x, y, w, h, image.page, image.path))
end

-- Colour stacks other than that for the colour of text, and all of them in a form. These say
-- what LuaTeX writes: after a pop, that is what the stack started with if nothing is left.
local page_stacks = {}
local function stack_of(stacks, id)
  local s = stacks[id]
  if not s then
    local first, mode, is_at_start = tex.host_color(id)
    if not first then return nil end
    s = { first, mode = mode, is_at_start = is_at_start }
    stacks[id] = s
  end
  return s
end
function State:stack_color(id, op, data, x, y)
  local s = stack_of(self.stacks, id)
  if not s then return end
  if op == 0 then s[#s] = data; s.is_changed = s.is_changed or #s == 1
  elseif op == 1 then s[#s + 1] = data
  elseif op == 2 then
    if #s == 1 then return end
    s[#s] = nil
  end
  if s[#s] ~= "" then self:literal(s.mode, s[#s], x, y) end
end
-- Every page starts with some of them.
function State:start_stacks(number)
  if number == 1 then page_stacks = {} end
  self.stacks = page_stacks
  local id = 1
  while true do
    local s = stack_of(page_stacks, id)
    if not s then return end
    if s.is_at_start and s[#s] ~= "" then self:literal(s.mode, s[#s], 0, 0) end
    id = id + 1
  end
end

-- LuaTeX calls this whenever a document saves a box, while the box still has its nodes.
function State.save_form(make_state, walk)
  tex.host_form(function(index, box, kind, margin, attributes, resources)
    local st = make_state()
    st.is_form = true
    st.resources = resources
    st.stacks = {}
    local w, h, d = node.direct.getwhd(box)
    walk(st, box, 0, 0)
    st:bin_flush_run()
    for _, s in pairs(st.stacks) do
      if #s > 1 or s.is_changed then are_forms_clean = false end
    end
    local bytes = concat(st.buf)
    if kind ~= 0 or not are_forms_clean or #attributes > 65535 or #bytes > MAX_BYTES then return end
    forms[index] = {
      bytes = bytes, fonts = st.fonts, flags = st.flags, glyphs = st.glyphs, images = st.images,
      width = w, height = h + d, margin = margin, attributes = attributes,
    }
  end)
end

end

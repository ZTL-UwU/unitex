-- Builds boxes with every kind of node that a list tells apart, most of which
-- the books do not have, and writes a list of each. See lists.mjs.
local list = dofile("page-list.lua")
local pt = 65536
local function make(id, sub, fields)
  local n = node.new(id, sub)
  for k, v in pairs(fields or {}) do n[k] = v end
  return n
end
local function chain(nodes)
  for i = 1, #nodes - 1 do nodes[i].next, nodes[i + 1].prev = nodes[i + 1], nodes[i] end
  return nodes[1]
end
local function h(nodes, ...) return (node.hpack(chain(nodes), ...)) end
local function v(nodes, ...) return (node.vpack(chain(nodes), ...)) end
local function rule(w, ht, d, sub, fields)
  local r = make("rule", sub, fields)
  r.width, r.height, r.depth = w, ht, d
  return r
end
local function black(w) return rule(w * pt, 5 * pt, 2 * pt) end
local function kern(w) return make("kern", 1, { kern = w }) end
local function glue(w, st, sto, sh, sho, sub, leader)
  local g = make("glue", sub)
  g.width, g.stretch, g.stretch_order, g.shrink, g.shrink_order = w, st or 0, sto or 0, sh or 0, sho or 0
  if leader then g.leader = leader end
  return g
end
local function shifted(box, by) box.shift = by return box end
local function what(name, fields) return make("whatsit", name, fields) end
local function literal(mode, data) return what("pdf_literal", { mode = mode, data = data or "0 0 m" }) end
local function color(command, data, stack)
  return what("pdf_colorstack", { stack = stack or 0, command = command, data = data })
end

-- Fonts that are only looked at, never put into a PDF.
local function chars(more)
  local t = {}
  for c = 32, 126 do t[c] = { width = 5 * pt + c * 101, height = 6 * pt, depth = pt, index = c + 1000 } end
  t[97].index = nil
  for c, char in pairs(more or {}) do t[c] = char end
  return t
end
local function define(name, fields)
  local t = { name = name, size = 10 * pt, designsize = 10 * pt, type = "real", parameters = {}, characters = chars() }
  for k, x in pairs(fields) do t[k] = x end
  return font.define(t)
end
local real = {}
for i, format in ipairs({ "opentype", "truetype", "type1", "type3" }) do
  real[i] = define("real" .. i, { format = format, filename = "/fonts/real" .. i, psname = "Réal" .. i,
    fullname = "Real " .. i, slant = i, extend = 900 + i, squeeze = 1000 })
end
local inner = define("inner", { type = "virtual", fonts = { { id = real[2] } }, characters = chars({
  [66] = { width = 7 * pt, height = 6 * pt, depth = 0, commands = { { "right", 1000 }, { "char", 67 } } },
}) })
local virtual = define("outer", { type = "virtual", fonts = { { id = real[1] }, { id = inner } }, characters = chars({
  [65] = { width = 9 * pt, height = 6 * pt, depth = 0, commands = {
    { "push" }, { "char", 70 }, { "down", 3000.4 }, { "font", 2 }, { "char", 66 }, { "pop" },
    { "slot", 1, 97 }, { "rule", 4000, 5000 }, { "rule", 0, 600 }, { "right", -200 }, { "char", 71 },
    { "special", "pdf:q" }, { "pdf", "q" }, { "lua", "" }, { "comment", "" },
  } },
}) })
local function glyph(f, c, fields)
  local g = make("glyph", 1, fields)
  g.font, g.char = f, c
  return g
end
local function word(f, s, fields)
  local t = {}
  for c in s:gmatch(".") do t[#t + 1] = glyph(f, c:byte(), fields) end
  return t
end
local function all(...)
  local t = {}
  for _, nodes in ipairs({ ... }) do
    for _, n in ipairs(nodes) do t[#t + 1] = n end
  end
  return t
end

local function leaders(sub, w, leader) return glue(w, 0, 0, 0, 0, sub, leader) end
local function rows(sub, size)
  return v({ leaders(sub, size, h({ black(3) })), kern(pt), leaders(sub, size, shifted(v({ black(2) }), 700)) })
end

-- Each is a function, because a list needs its own nodes.
local cases = {
  glue = function()
    return v({
      h({ black(1), glue(pt, pt, 0), black(1), glue(2 * pt, 3 * pt, 0), black(1) }, 20 * pt, "exactly"),
      h({ black(1), glue(9 * pt, 0, 0, 5 * pt), black(1), glue(9 * pt, 0, 0, 3 * pt), black(1) }, 14 * pt, "exactly"),
      h({ black(1), glue(0, pt, 2), black(1), glue(0, pt, 3), black(1), glue(0, 7, 3) }, 99 * pt, "exactly"),
      glue(3 * pt, pt, 0, pt, 0), kern(777), rule(-1073741824, 2 * pt, 0),
      h({ rule(pt, -1073741824, -1073741824), shifted(h({ black(2) }), 3 * pt), shifted(v({ black(2), kern(5), black(3) }), -pt),
        rule(0, pt, pt), rule(-1073741824, pt, 0), rule(pt, -pt, 0), make("margin_kern", 0, { width = 99 }) }),
    }, 80 * pt, "exactly")
  end,
  shrink = function()
    return v({ h({ black(9) }), glue(30 * pt, 0, 0, pt, 2), h({ black(8) }), glue(30 * pt, 0, 0, 2 * pt, 2), h({ black(7) }) },
      40 * pt, "exactly")
  end,
  leaders = function()
    local t = {}
    for sub = 100, 103 do
      t[#t + 1] = h({ kern(1234), leaders(sub, 31 * pt, h({ black(3) })), leaders(sub, 23 * pt, shifted(v({ black(2), black(1) }), 321)),
        leaders(sub, 9 * pt, rule(0, pt, pt)), leaders(sub, 9 * pt, rule(0, -1073741824, -1073741824)), leaders(sub, 0, h({ black(1) })), black(1) })
      t[#t + 1] = rows(sub, 41 * pt)
      t[#t + 1] = leaders(sub, 7 * pt, rule(-1073741824, 0, 0))
      t[#t + 1] = leaders(sub, 7 * pt, rule(3 * pt, 0, 0))
    end
    return v(t)
  end,
  glyphs = function()
    local rest = make("disc", 0)
    rest.pre, rest.replace = glyph(real[1], 45), chain(word(real[1], "ffi"))
    local nested = make("disc", 0)
    nested.pre = glyph(real[1], 45)
    return v({
      h(all(word(real[1], "Hello"), { glue(3 * pt, pt) }, word(real[1], "wide", { expansion_factor = 20000 }),
        word(real[2], "tight", { expansion_factor = -15000 }), { make("kern", 0, { kern = 999, expansion_factor = 33 }) },
        word(real[3], "up", { xoffset = 111, yoffset = 222 }), word(real[4], "a?"), { rest, nested }, word(real[1], "after"))),
      h(word(real[2], ("many.glyphs."):rep(60))),
      h(all(word(virtual, "A"), word(virtual, "A", { expansion_factor = 5000, xoffset = 5, yoffset = 6 }), word(virtual, "b"), word(inner, "B"))),
    })
  end,
  colors = function()
    return v({
      color(1, "1 0 0 rg"), h({ black(1), color(1, "0 1 0 rg"), black(1), color(2, "") , color(2, ""), color(2, ""), color(1, "0 0 1 rg") }),
      h({ black(2), color(0, "0 g"), color(3, "") }), color(2, ""), h({ black(3), color(1, "1 g", 3) }),
      v({ h({ color(1, "0.5 g") , v({ h({ black(1) }), h({ black(1) }) }) }), h({ black(1) }) }), h({ color(2, "", 3), color(0, "x", 7), color(9, "z"), color(9, " ") }),
    })
  end,
  effects = function()
    local late = what("late_lua")
    late.data = "x"
    local user = what("user_defined", { user_id = 1, type = 100, value = 5 })
    return v({
      literal(1), what("pdf_late_literal"), what("special", { data = "pdf:content q" }), what("special", { data = "papersize=1pt" }),
      what("pdf_save"), what("pdf_setmatrix", { data = "1 0 0 1" }), h({ black(1) }), what("pdf_restore"), late,
      h({ literal(0), what("special", { data = "pdf:" .. ("\u{20AC}"):rep(22000) }), what("pdf_late_literal"), what("special", { data = "PDF:x" }), what("special", { data = " pdf:x" }), what("pdf_save"),
        what("pdf_setmatrix", { data = "0 1 -1 0" }), black(1), what("pdf_restore"), what("save_pos"), what("close") }),
      h({ user }), h({ kern(0) }), node.new("hlist"), h({ make("penalty") }),
    })
  end,
  kinds = function()
    local par = make("local_par")
    par.box_left_width = 5
    return v({
      rule(4 * pt, 3 * pt, pt, 2, { index = 4 }), rule(4 * pt, 3 * pt, pt, 3), rule(pt, pt, pt, 1), make("ins"), make("mark"), make("penalty"),
      make("style"),
      h({ par, make("math", 0, { surround = 300 }), black(1), make("math", 1), glue(pt, pt, 0), make("math", 0, { width = pt, stretch = 2 * pt }), make("math", 1, { width = pt }), rule(4 * pt, 3 * pt, pt, 2, { index = 2 }),
        rule(4 * pt, 3 * pt, pt, 3), rule(pt, pt, pt, 1), rule(pt, pt, pt, 4), rule(pt, pt, pt, 9), make("dir", 0, { dir = "+TRT" }), make("dir", 0, { dir = "+TLT" }),
        make("ins"), make("adjust"), make("boundary"), make("mark"), make("style"), make("style"), black(1) }, 60 * pt, "exactly"),
    })
  end,
}
local names = {}
for name in pairs(cases) do names[#names + 1] = name end
table.sort(names)

local out = assert(io.open("lists.txt", "wb"))
local function write(name, bytes)
  out:write(name, " ", #bytes, "\n")
  local file = assert(io.open(name .. ".bin", "wb"))
  file:write(bytes)
  file:close()
end
tex.pagewidth, tex.pageheight = 600 * pt, 800 * pt
tex.hoffset, tex.voffset = 3 * pt, -2 * pt
-- The same on any page: no page is written here, so none leaves colours open for the next.
for _, first in ipairs({ 1, 5 }) do
  for i, name in ipairs(names) do
    write(name .. "-" .. first, list.page(cases[name](), first + i - 1))
  end
end
for _, name in ipairs(names) do write(name .. "-paragraph", list.paragraph(cases[name]())) end
-- Boxes that a document saves, and what names in operators stand for.
pdf.setpageresources("/ExtGState << /half << /ca .5 >> /soft << /SMask << /S /Luminosity /G 2 0 R >> >> >>")
local inside = pdf.newcolorstack("0 1 0 rg", "direct", false)
local around = pdf.newcolorstack("/half gs", "page", true)
local function save(nodes, attributes, resources, is_immediate)
  return tex.saveboxresource(h(nodes), attributes, resources, is_immediate or false, 0, pt)
end
local small = save({ black(3), literal(0, "0 0 1 1 re f") })
local mask = save({ literal(2, "/Sh sh") }, "/Group << /S /Transparency >>", "/Shading << /Sh << /ShadingType 2 >> >>", true)
local large = save({ color(1, "1 0 0 rg", inside), rule(6 * pt, 7 * pt, 0, 1, { index = small }), color(2, "", inside) })
local function saved()
  return v({
    h({ rule(4 * pt, 3 * pt, pt, 1, { index = small }), black(1), rule(9 * pt, 7 * pt, 0, 1, { index = large }) }),
    rule(2 * pt, 3 * pt, pt, 1, { index = mask }),
    h({ literal(1, "/half gs"), literal(1, "/half gs"), literal(0, "/soft gs"), literal(1, "/none gs") }),
    h({ color(1, "0 0 1 rg", around), black(1), color(0, "0 1 1 rg", around), color(2, "", around), color(2, "", around) }),
  })
end
for _, number in ipairs({ 1, 5 }) do write("saved-" .. number, list.page(saved(), number)) end
write("saved-paragraph", list.paragraph(saved()))
out:close()

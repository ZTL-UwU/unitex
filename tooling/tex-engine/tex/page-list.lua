-- SPDX-License-Identifier: MIT
-- Taken from tex/rtex-dl.lua of realtime-tex, https://github.com/HenryXiaoYang/realtime-tex.
-- unitex changed it on 2026-12-29: it only writes lists of a page or paragraph as bytes.
-- Tags for paragraphs and units, pictures, math owners and lists as Lua tables are gone.
--
-- MIT License
--
-- Copyright (c) 2026 Henry Yang and the realtime-tex contributors
--
-- Permission is hereby granted, free of charge, to any person obtaining a copy
-- of this software and associated documentation files (the "Software"), to deal
-- in the Software without restriction, including without limitation the rights
-- to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
-- copies of the Software, and to permit persons to whom the Software is
-- furnished to do so, subject to the following conditions:
--
-- The above copyright notice and this permission notice shall be included in all
-- copies or substantial portions of the Software.
--
-- THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
-- IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
-- FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
-- AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
-- LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
-- OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
-- SOFTWARE.

-- Traverses a node list with the position arithmetic of LuaTeX's hlist_out/vlist_out and
-- writes the list of what a page or a paragraph draws. pages.lua uses it. Coordinates in
-- scaled points, y grows downward. The bytes are described and read in
-- packages/compiler-api/src/display-list/format.ts.
--
-- What the traversal hands to State:emit (compact arrays):
--   {"g", font_id, char, glyph_index, x, y_baseline, width, expansion_factor}
--   {"r", x, y_top, width, height}                      rule
--   {"c", stack, cmd, data}                             pdf_colorstack whatsit
--   {"l", mode, data}                                   PDF operators in a \special
--   {"u", kind, detail}                                 unsupported node (page degraded)
--   {"m", "on"|"off", x}                                math boundary marker
-- Images, saved boxes and pdf_literal whatsits go to page-list-drawings.lua.
--   {"M", "save"|"set"|"restore", x, y, data}           pdf_save / pdf_setmatrix / pdf_restore:
--                                                       `set` transforms what follows by the
--                                                       matrix "a b c d" about the point (x, y)
local M = {}
local D = node.direct
local todirect, getfield, getwhd = D.todirect, D.getfield, D.getwhd
local floor = math.floor
local pack, concat = string.pack, table.concat

local F = dofile(kpse.find_file("page-list-fonts.lua", "lua") or "page-list-fonts.lua")
local font_descriptor = F.font_descriptor

-- One state per traversal. Records go into `buf` in drawing order, at the top level or inside
-- a line.
local State = {}
State.__index = State

local function new_state(lines_at_top)
  return setmetatable({
    -- a paragraph has lines, a page does not
    lines_at_top = lines_at_top, in_line = false, nlines = 0,
    buf = {}, rn = 0, fonts = {}, flags = {},
    glyphs = 0, images = 0, inserts = 0,
    -- colour stacks (stack id -> entries, bottom first) as the PDF backend has them (`cs`),
    -- and as a host has them that leaves out the lines (`ocs`)
    cs = {}, ocs = {},
    -- names in PDF operators that the list has said already, and the bytes of saved boxes
    known = {}, late = {}, size = 0,
  }, State)
end

local function bstr(s)
  s = tostring(s or "")
  if #s > 65535 then
    -- cut before a character, not inside one: the reader rejects invalid UTF-8
    local n = 65535
    while n > 0 and s:byte(n + 1) & 0xC0 == 0x80 do n = n - 1 end
    s = s:sub(1, n)
  end
  return pack("<s2", s)
end

-- Records are appended to self.buf as they are produced;
-- consecutive glyphs with the same font/baseline/expansion are coalesced into one GLYPHS run.
-- A glyph run is a flat integer array (char, glyph index, x, width per glyph) packed once at
-- flush time with a cached repeated format: cheaper than one string.pack per glyph.
local RUN_FMT = setmetatable({}, { __index = function(t, k) local f = "<" .. ("I4I4i4i4"):rep(k); t[k] = f; return f end })
local RUN_CHUNK = 256  -- glyphs per pack call (bounds the format string and the unpack size)
local unpack = table.unpack
function State:bin_flush_run()
  if self.open then self:flush_literal() end
  local run = self.run
  if run then
    local k = self.rn
    local n = k // 4
    self.glyphs = self.glyphs + n
    local head = pack("<I4i4i4I4", self.run_font, self.run_y, self.run_ef, n)
    local body
    if n <= RUN_CHUNK then
      body = pack(RUN_FMT[n], unpack(run, 1, k))
    else
      local parts, np = {}, 0
      for i = 1, k, RUN_CHUNK * 4 do
        local j = i + RUN_CHUNK * 4 - 1
        if j > k then j = k end
        np = np + 1
        parts[np] = pack(RUN_FMT[(j - i + 1) // 4], unpack(run, i, j))
      end
      body = concat(parts, "", 1, np)
    end
    self.buf[#self.buf + 1] = pack("<Bs4", 0x20, head .. body)
    self.run = nil
    self.rn = 0
  end
end
function State:bin_rec(tag, payload)
  self:bin_flush_run()
  self.buf[#self.buf + 1] = pack("<Bs4", tag, payload)
end

function State:emit(item)
  local t = item[1]
  if t == "g" then
    local f, y, ef = item[2], item[6], item[8] or 0
    if not self.run or f ~= self.run_font or y ~= self.run_y or ef ~= self.run_ef then
      self:bin_flush_run()
      self.run, self.rn, self.run_font, self.run_y, self.run_ef = {}, 0, f, y, ef
    end
    local n = self.rn
    local run = self.run
    run[n + 1], run[n + 2], run[n + 3], run[n + 4] = item[3] or 0, item[4] or 0xFFFFFFFF, item[5], item[7]
    self.rn = n + 4
    -- (glyphs are counted at flush time)
  elseif t == "r" then self:bin_rec(0x21, pack("<i4i4i4i4", item[2], item[3], item[4], item[5]))
  elseif t == "c" then
    local cmd = item[3]; if type(cmd) ~= "number" then cmd = 255 end
    self:bin_rec(0x22, pack("<BBI2", cmd, 0, item[2] or 0) .. bstr(item[4]))
  elseif t == "l" then self:bin_rec(0x23, pack("<i4", item[2] or 0) .. bstr(item[3]))
  elseif t == "u" then self:bin_rec(0x24, bstr(item[2]) .. bstr(type(item[3]) == "table" and "" or item[3]))
  elseif t == "m" then self:bin_rec(0x25, pack("<Bi4", item[2] == "on" and 1 or 0, item[3]))
  elseif t == "M" then
    local op = item[2] == "save" and 0 or (item[2] == "set" and 1 or 2)
    self:bin_rec(0x28, pack("<Bi4i4", op, item[3], item[4]) .. bstr(item[5]))
  end
end
function State:flag(kind, detail)
  local f = self.flags
  f[kind] = (f[kind] or 0) + 1
  if detail and not f[kind .. "_detail"] then f[kind .. "_detail"] = detail end
end
function State:usefont(f)
  if not self.fonts[f] then self.fonts[f] = font_descriptor(f) end
end

-- Colour stacks. A host may draw what is outside the lines first, and a line without the lines
-- before it, so a pop outside can belong to a push inside a line. Each line therefore starts by
-- pushing the stacks in force and ends by popping them. After each line come the pushes and
-- pops that bring what is outside to the stacks after the line.
local function color_cmd(cmd, data)
  if type(cmd) == "number" and cmd >= 0 and cmd <= 3 then return cmd end
  return (data or ""):match("%S") and 1 or 2  -- what hosts do with an unknown command
end
local function apply_color(stacks, stack, op, data)
  local s = stacks[stack]
  if not s then s = {}; stacks[stack] = s end
  if op == 0 then s[#s > 0 and #s or 1] = data
  elseif op == 1 then s[#s + 1] = data
  elseif op == 2 then s[#s] = nil end
end
local function stack_ids(...)
  local seen, ids = {}, {}
  for _, stacks in ipairs({ ... }) do
    for id, s in pairs(stacks) do
      if #s > 0 and not seen[id] then seen[id] = true; ids[#ids + 1] = id end
    end
  end
  table.sort(ids)
  return ids
end

-- pdf_colorstack whatsit
function State:color(stack, cmd, data, x, y)
  local op = color_cmd(cmd, data)
  if self.stacks and (stack ~= 0 or self.is_form) then
    return self:stack_color(stack, op, data, x, y)
  end
  local s = self.cs[stack]
  -- a pop with nothing pushed would take a host's entry from before the line
  if op == 2 and self.in_line and not (s and #s > 0) then return end
  if self.stacks and op == 2 and #s <= self.set_colors then return end
  if self.stacks and op == 0 and #s == 0 then self.set_colors = 1 end
  apply_color(self.cs, stack, op, data)
  if not self.in_line then apply_color(self.ocs, stack, op, data) end
  self:emit({ "c", stack, cmd, data })
end

-- Bring the colour stacks outside the lines to the real ones.
function State:sync_other_colors()
  for _, id in ipairs(stack_ids(self.cs, self.ocs)) do
    local s, o = self.cs[id] or {}, self.ocs[id] or {}
    local p = 0
    while p < #s and p < #o and s[p + 1] == o[p + 1] do p = p + 1 end
    for _ = p + 1, #o do self:emit({ "c", id, 2, "" }) end
    for k = p + 1, #s do self:emit({ "c", id, 1, s[k] }) end
    local copy = {}
    for k = 1, #s do copy[k] = s[k] end
    self.ocs[id] = copy
  end
end

local function own(name) return dofile(kpse.find_file(name, "lua") or name) end
own("page-list-drawings.lua")(State)
local vlist_out, hlist_out = own("page-list-walk.lua")(State, F)
State.save_form(new_state, function(st, box, x, y)
  if node.direct.getid(box) == node.id("vlist") then return vlist_out(st, box, x, y) end
  local _, h = getwhd(box)
  hlist_out(st, box, x, y + h)
end)

function State:begin_line(n, x, baseline, w, h, d)
  self.nlines = self.nlines + 1
  self.in_line = true
  -- the first number would be a paragraph's
  self:bin_rec(0x10, pack("<i4i4i4i4i4i4i4dBB", 0, self.nlines, x, baseline, w, h, d,
    getfield(n, "glue_set") or 0.0, getfield(n, "glue_sign") or 0, getfield(n, "glue_order") or 0))
  for _, id in ipairs(stack_ids(self.cs)) do
    for _, data in ipairs(self.cs[id]) do self:emit({ "c", id, 1, data }) end
  end
end
function State:end_line()
  for _, id in ipairs(stack_ids(self.cs)) do
    for _ = 1, #self.cs[id] do self:emit({ "c", id, 2, "" }) end
  end
  self:bin_rec(0x11, "")
  self.in_line = false
  self:sync_other_colors()
end

local function font_kind(d)
  if d.type == "virtual" then return 5 end
  local fmt = d.format
  if fmt == "opentype" then return 1 elseif fmt == "truetype" then return 2
  elseif fmt == "type1" then return 3 elseif fmt == "type3" then return 4 end
  return 0
end

-- The rest of a list whose item records are in st.buf: META (`m4`..`m8` are its page number,
-- page width, page height and origin slots), FONT and FLAG records, the end record and the
-- header. Fonts and flags go out in key order, so the same content always gives the same bytes
-- (pages are compared by their bytes).
local function finish(st, page_bit, w, h, d, m4, m5, m6, m7, m8)
  st:bin_flush_run()
  local buf = st.buf
  buf[#buf + 1] = pack("<Bs4", 0x01, pack("<i4i4i4i4i4i4i4i4I4I4", w, h, d, m4, m5, m6, m7, m8, st.glyphs, st.images))
  local ids = {}
  for id in pairs(st.fonts) do ids[#ids + 1] = id end
  table.sort(ids)
  for _, id in ipairs(ids) do
    local fd = st.fonts[id]
    buf[#buf + 1] = pack("<Bs4", 0x02, pack("<I4i4BBI2i4i4i4i4", fd.id or id, floor((fd.size or 0) + 0.5), font_kind(fd), 0,
      fd.subfont or 0, floor((fd.slant or 0) + 0.5), floor((fd.extend or 0) + 0.5), floor((fd.squeeze or 0) + 0.5),
      floor((fd.designsize or 0) + 0.5)) .. bstr(fd.filename) .. bstr(fd.psname) .. bstr(fd.name) .. bstr(fd.fullname) .. bstr(fd.format))
  end
  local keys = {}
  for k in pairs(st.flags) do keys[#keys + 1] = k end
  table.sort(keys)
  for _, k in ipairs(keys) do
    local v = st.flags[k]
    buf[#buf + 1] = pack("<Bs4", 0x03, bstr(k) .. pack("<i4", type(v) == "number" and floor(v) or 1))
  end
  buf[#buf + 1] = pack("<Bs4", 0xFF, "")
  local body = concat(buf)
  return pack("<c4I2I2I4I4", "RTDL", 1, page_bit, 16 + #body, 0) .. body
end

-- A paragraph box, a \vbox whose top-level hlists are the lines. Origin: its top left.
function M.paragraph(boxnode)
  local box = todirect(boxnode)
  local st = new_state(true)
  local w, h, d = getwhd(box)
  vlist_out(st, box, 0, 0)
  return finish(st, 0, w, h, d, 0, 0, 0, 0, st.inserts)
end

-- A shipped page box. Origin: the page's top left. The box is offset by (1in + \hoffset,
-- 1in + \voffset), as the PDF backend does.
function M.page(boxnode, number)
  local box = todirect(boxnode)
  local st = new_state(false)
  local one_inch = 4736286  -- 72.27pt in sp
  local ox = one_inch + tex.hoffset
  local oy = one_inch + tex.voffset
  local w, h, d = getwhd(box)
  -- the backend's colour stacks carry over from the previous page
  st:start_colors()
  st:start_stacks()
  vlist_out(st, box, ox, oy)
  -- the whole page is turned, as pdflscape does, or all of them
  local _, attributes, all = tex.host_page()
  if (attributes .. " " .. all):find("/Rotate", 1, true) then st:flag("rotate") end
  return finish(st, 1, w, h, d, number, tex.pagewidth, tex.pageheight, ox, oy)
end

-- A host can load this before the document class. Then boxes that the preamble saves are known
-- too, such as those of some themes of beamer.
package.loaded["unitex.page-list"] = M
return M

-- SPDX-License-Identifier: MIT
-- Taken from tex/rtex-dl-fonts.lua of realtime-tex, https://github.com/HenryXiaoYang/realtime-tex.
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

-- What page-list.lua and page-list-walk.lua need to know about fonts, and TeX's rounding:
-- glyph indices per font (TFM virtual fonts resolved to their base fonts), font expansion,
-- and the font descriptions that a list carries. Results are cached per font id for the life
-- of the process.
local floor, ceil = math.floor, math.ceil

-- TeX's round(): web2c zround.
local function tex_round(r)
  if r >= 0 then return floor(r + 0.5) else return ceil(r - 0.5) end
end
local BILLION = 1000000000.0
local function vet_glue(g)
  if g > BILLION then return BILLION elseif g < -BILLION then return -BILLION else return g end
end
-- TeX's round_xn_over_d (tex.web §107 variant used by pdfTeX/LuaTeX for expansion).
local function round_xn_over_d(x, n, d)
  local positive = x >= 0
  if not positive then x = -x end
  local t = (x % 32768) * n
  local u = (x // 32768) * n + (t // 32768)
  local v = (u % d) * 32768 + (t % 32768)
  u = 32768 * (u // d) + (v // d)
  v = v % d
  if 2 * v >= d then u = u + 1 end
  if positive then return u else return -u end
end
-- Per font: its characters, glyph indices (`idx`) and expanded advance widths (`ew`).
local font_cache = {}

-- Base fonts of TFM virtual fonts, defined on first use: "name@size" -> font id, or false when
-- the font cannot be loaded.
-- font.getfont does not return a font defined from Lua with its name, so the cache entry is built
-- from the TFM table itself.
local vf_base_ids = {}
local function vf_base_font(name, size)
  local key = name .. "@" .. size
  local id = vf_base_ids[key]
  if id == nil then
    id = false
    local ok, t = pcall(font.read_tfm, name, size)
    if ok and t then
      local chars = t.characters
      local ok2, nid = pcall(font.define, t)
      if ok2 and nid then
        id = nid
        font_cache[nid] = { tfm = { name = name, size = size, designsize = t.designsize,
                                    type = "real", format = "unknown",
                                    slant = 0, extend = 1000, squeeze = 1000 },
                            chars = chars or {}, idx = {}, ew = {}, virtual = false }
      end
    end
    vf_base_ids[key] = id
  end
  return id or nil
end

-- A TFM font with a .vf file (newtxmath's ntxmi/ntxsy/ntxexx, ...) comes back from font.getfont
-- as type "real" without commands: the PDF backend reads the .vf only at shipout. Read it here
-- so emit_virtual can expand its characters into the real fonts. Returns chars, fonts or nil.
local function tfm_virtual(tfm)
  if tfm.type == "virtual" or tfm.filename or not tfm.name or not tfm.size then return nil end
  if not kpse.find_file(tfm.name, "vf") then return nil end
  local ok, vf = pcall(font.read_vf, tfm.name, tfm.size)
  if not ok or not vf or not vf.characters or not vf.fonts then return nil end
  local fonts = {}
  for i, bf in ipairs(vf.fonts) do
    local id = bf.name and vf_base_font(bf.name, bf.size or tfm.size)
    if not id then return nil end
    fonts[i] = { id = id }
  end
  return vf.characters, fonts
end

local function font_entry(f)
  local e = font_cache[f]
  if not e then
    -- Only LuaTeX itself knows the fonts of the format, such as those for circles.
    local tfm = font.getfont(f) or f ~= 0 and font.getcopy(f) or nil
    e = { tfm = tfm, chars = tfm and tfm.characters or {}, idx = {}, ew = {},
          virtual = tfm and tfm.type == "virtual" or false,
          fonts = tfm and tfm.fonts or nil }
    if tfm and not e.virtual then
      local vchars, vfonts = tfm_virtual(tfm)
      if vchars then e.chars, e.fonts, e.virtual = vchars, vfonts, true end
    end
    font_cache[f] = e
  end
  return e
end
-- Glyph index for the renderer, or 0xFFFFFFFF. The advance width comes from the engine
-- (node.direct.getwidth on the glyph node), which is the integer TeX uses, not the possibly
-- fractional value of the font table.
local function glyph_index(e, c)
  local gi = e.idx[c]
  if gi == nil then
    local ch = e.chars[c]
    gi = (ch and ch.index) or 0xFFFFFFFF
    e.idx[c] = gi
  end
  return gi
end

-- Expansion: LuaTeX's expansion_factor of glyphs, in millionths.
local EXP_DENOM = 1000000
local function expand(w, ef)
  if ef == 0 then return w end
  return round_xn_over_d(w, EXP_DENOM + ef, EXP_DENOM)
end

-- What a list says about a font. Cached per font id: font ids are
-- never reused within a process, and font.getfont() builds a fresh (large) table for TFM
-- fonts on every call.
local descriptor_cache = {}
local function font_descriptor(f)
  local d = descriptor_cache[f]
  if d then return d end
  local t = font_entry(f).tfm
  if not t then
    d = { id = f }
  else
    d = {
      id = f, name = t.name, fullname = t.fullname, psname = t.psname, filename = t.filename,
      format = t.format, type = t.type, size = t.size, designsize = t.designsize,
      slant = t.slant, extend = t.extend, squeeze = t.squeeze, subfont = t.subfont,
    }
  end
  descriptor_cache[f] = d
  return d
end

return {
  BILLION = BILLION,
  font_cache = font_cache,
  tex_round = tex_round,
  vet_glue = vet_glue,
  font_entry = font_entry,
  glyph_index = glyph_index,
  expand = expand,
  font_descriptor = font_descriptor,
}

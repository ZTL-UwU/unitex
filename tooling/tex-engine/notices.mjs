/** Writes NOTICES.txt: the licences of what is in the package. */
import { readFileSync, writeFileSync } from "node:fs"

const texlive = "/work/texlive"
const mplib = `${texlive}/texk/web2c/mplibdir`
const luatex = `${texlive}/texk/web2c/luatexdir`
const emscripten = `${process.env.EMSDK}/upstream/emscripten`
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n")

/** A comment of a source file, from one text up to another. */
function excerpt(file, from, to) {
  const text = read(file)
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`No notice in ${file}`)
  return text.slice(start, end + to.length)
}

const lua = excerpt(
  `${texlive}/libs/lua53/lua53-src/src/lua.h`,
  "* Copyright (C)",
  "SOFTWARE."
)

const parts = [
  [
    "LuaTeX, with parts of pdfTeX",
    "Copyright 1996-2026 Han The Thanh, Taco Hoekwater, Hans Hagen, Luigi Scarso and others. GPL 2 or later. Changed by unitex between 2026-12-25 and 2026-12-30: see luatex.patch, record.h and bridge.c, which are under the same licence. It contains GNU libavl, copyright 1998-2004 Free Software Foundation, under the same licence.",
    read(`${texlive}/texk/web2c/pdftexdir/COPYINGv2`),
  ],
  [
    "LuaTeX with MetaPost's library, as in luatex.wasm",
    "Parts of MetaPost's library are under the LGPL 3 or later, so luatex.wasm as a whole is under the GPL 3 or later.",
    read(`${texlive}/texk/dvipng/dvipng-src/COPYING`),
  ],
  [
    "LuaTeX's font loader and its Unicode tables, from FontForge",
    "",
    read(`${luatex}/luafontloader/fontforge/LICENSE`),
  ],
  [
    "MetaPost's library",
    "",
    `${excerpt(
      `${mplib}/mp.w`,
      "This file is part of MetaPost",
      "more info."
    ).replaceAll("\n%", "\n")}

Its Lua interface and its reader of font metrics are copyright 2008-2012 Taco Hoekwater, under the LGPL 3 or later:

${read(`${texlive}/texk/dvipng/dvipng-src/COPYING.LESSER`)}`,
  ],
  [
    "decNumber, in MetaPost's library",
    "Copyright (c) IBM Corporation, 2000-2010. All rights reserved. Under the ICU License:",
    excerpt(
      `${texlive}/libs/icu/icu-src/LICENSE`,
      "ICU License - ICU 1.8.1",
      "of the copyright holder."
    ),
  ],
  [
    "SyncTeX",
    "",
    excerpt(
      `${texlive}/texk/web2c/synctexdir/synctex.c`,
      "Copyright (c)",
      "authorization from the copyright holder."
    ),
  ],
  [
    "LibHnj, which hyphenates",
    "(C) 1998 Raph Levien, (C) 2001 ALTLinux, Moscow, (C) 2001 Peter Novodvorsky. Used under the LGPL 2 or later, which is printed for zziplib. Changed for LuaTeX.",
    "",
  ],
  ["Kpathsea", "", read(`${texlive}/texk/kpathsea/COPYING.LESSERv2`)],
  ["Lua 5.3", "", lua],
  ["HarfBuzz", "", read(`${texlive}/libs/harfbuzz/harfbuzz-src/COPYING`)],
  [
    "Graphite2",
    "Used under the GPL 2 or later.",
    read(`${texlive}/libs/graphite2/graphite2-src/COPYING`),
  ],
  ["libpng", "", read(`${texlive}/libs/libpng/libpng-src/LICENSE`)],
  ["zlib", "", read(`${texlive}/libs/zlib/zlib-src/LICENSE`)],
  [
    "zziplib",
    "Used under the LGPL 2 or later.",
    read(`${texlive}/libs/zziplib/zziplib-src/COPYING.LIB`),
  ],
  [
    "pplib",
    "By Pawel Jackowski, written for LuaTeX. It contains:",
    `${excerpt(`${texlive}/libs/pplib/pplib-src/src/util/utilmd5.c`, "Copyright (C) 1999", "ghost@aladdin.com")}\n\n${excerpt(`${texlive}/libs/pplib/pplib-src/src/util/utilsha.c`, "Copyright (c) 2000-2001", "SUCH DAMAGE.")}`,
  ],
  ["luaharfbuzz", "", read(`${luatex}/luaharfbuzz/LICENSE`)],
  ["LuaSocket", "", readFileSync(`${luatex}/luasocket/LICENSE`, "latin1")],
  ["LuaFileSystem", "", read(`${luatex}/luafilesystem/LICENSE`)],
  ["luaffi", "", read(`${luatex}/luaffi/LICENSE`)],
  [
    "LPeg 1.0.1 and the MD5 library for Lua",
    "Copyright 2007-2017 Lua.org, PUC-Rio, and by Roberto Ierusalimschy and Marcela Ozorio Suarez, PUC-Rio. Both have the licence of Lua:",
    lua,
  ],
  [
    "LuaZip",
    "",
    excerpt(
      `${luatex}/luazip/doc/us/license.html`,
      "Copyright &copy;",
      "THE SOFTWARE."
    )
      .replaceAll(/<[^>]*>/g, "")
      .replaceAll("&copy;", "(c)"),
  ],
  [
    "lzlib",
    "",
    excerpt(
      `${luatex}/luazlib/README`,
      "* Author    : Tiago Dionizio",
      "DEALINGS IN THE SOFTWARE."
    ),
  ],
  [
    "Selene Unicode",
    "It has the licence of Lua, like the file of Lua that it is based on, and that of Tcl.",
    excerpt(
      `${luatex}/slnunicode/slnunico.c`,
      "*\tSelene Unicode/UTF-8",
      "*/"
    ).slice(0, -2),
  ],
  ["Emscripten", "", read(`${emscripten}/LICENSE`)],
  // The C library, malloc and what the compiler needs.
  [
    "musl, the C library of luatex.wasm",
    "",
    read(`${emscripten}/system/lib/libc/musl/COPYRIGHT`),
  ],
  [
    "dlmalloc, in luatex.wasm",
    "",
    "Written by Doug Lea and released to the public domain, as explained at\nhttp://creativecommons.org/publicdomain/zero/1.0/",
  ],
  ...["compiler-rt", "libcxx", "libcxxabi", "libunwind"].map((name) => [
    `LLVM's ${name}`,
    "",
    read(`${emscripten}/system/lib/${name}/LICENSE.TXT`),
  ]),
  [
    "tex/page-list.lua, page-list-walk.lua and page-list-fonts.lua, from realtime-tex",
    "Taken from https://github.com/HenryXiaoYang/realtime-tex and changed by unitex on 2026-12-29. Each file says how.",
    excerpt(
      "/recipe/tex/page-list.lua",
      "-- MIT License",
      "-- SOFTWARE."
    ).replaceAll(/^-- ?/gm, ""),
  ],
  [
    "unitex: protocol.mjs, sources.mjs and tex/pages.lua",
    "Under the GPL 2 or later, like LuaTeX. See the licence above.",
    "",
  ],
  [
    "unitex: tick.c and tex/page-list-drawings.lua",
    "",
    read("/recipe/licences/unitex.txt"),
  ],
]

const line = "=".repeat(80)
let out = "NOTICES OF @unitex/tex-engine\n"
for (const [name, note, text] of parts)
  out += `\n${line}\n${name}\n${line}\n\n${note ? `${note}\n\n` : ""}${text.trim()}\n`
writeFileSync("NOTICES.txt", out)

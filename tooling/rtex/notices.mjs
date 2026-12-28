/** Writes NOTICES.txt: the licences of what engine.sh and core.sh link. */
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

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
    "Copyright 1996-2026 Han The Thanh, Taco Hoekwater, Hans Hagen, Luigi Scarso and others. GPL 2 or later. Changed by unitex on 2026-12-25: see luatex.patch. It contains GNU libavl, copyright 1998-2004 Free Software Foundation, under the same licence.",
    read(`${texlive}/texk/web2c/pdftexdir/COPYINGv2`),
  ],
  [
    "LuaTeX with MetaPost's library, as in host.wasm and live.wasm",
    "Parts of MetaPost's library are under the LGPL 3 or later, so both engines are under the GPL 3 or later.",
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
  // The C library, malloc and what the compiler needs, for both engines.
  [
    "musl, the C library of host.wasm, live.wasm and core.wasm",
    "",
    read(`${emscripten}/system/lib/libc/musl/COPYRIGHT`),
  ],
  [
    "dlmalloc, in host.wasm, live.wasm and core.wasm",
    "",
    "Written by Doug Lea and released to the public domain, as explained at\nhttp://creativecommons.org/publicdomain/zero/1.0/",
  ],
  [
    "wasi-libc, in core.wasm",
    "Around musl. Its licences are:",
    read("/recipe/licences/wasi-libc.txt"),
  ],
  ...["compiler-rt", "libcxx", "libcxxabi", "libunwind"].map((name) => [
    `LLVM's ${name}`,
    "",
    read(`${emscripten}/system/lib/${name}/LICENSE.TXT`),
  ]),
  [
    "realtime-tex",
    "Changed by unitex on 2026-12-25: see https://github.com/ZTL-UwU/realtime-tex.",
    read("/work/rtex/LICENSE"),
  ],
  [
    "unitex changes to LuaHBTeX on 2026-12-28",
    "live.patch, record.inc, bridge.c and the live engine adapter are under the GPL 2 or later, like LuaTeX. See the licence above.",
    "",
  ],
  [
    "unitex: luatex.patch, tick.c and hash.wasm",
    "luatex.patch is under the GPL 2 or later, like LuaTeX. The rest:",
    read("/recipe/licences/unitex.txt"),
  ],
]

// Crates of core.wasm. Texts that differ only in their white space are one.
const registry = "/work/cargo/registry/src"
const [index] = readdirSync(registry)
const texts = new Map()
for (const line of read("/work/crates.txt").trim().split("\n")) {
  const [crate, licence] = line.split("|")
  const [, name, version] = /^(\S+) v(\S+)$/.exec(crate)
  if (name.startsWith("rtex-")) continue
  const folder = join(registry, index, `${name}-${version}`)
  const files = readdirSync(folder).filter((file) =>
    /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(file)
  )
  // A few crates name their licence without its text.
  if (files.length === 0) files.push("")
  for (const file of files) {
    const text = file ? read(join(folder, file)) : `Licence: ${licence}`
    const key = text.replace(/\s+/g, " ").trim()
    const entry = texts.get(key) ?? { text, users: new Set() }
    texts.set(key, entry)
    entry.users.add(`${name} ${version}`)
  }
}

// Rust's standard library, and what it contains, as Rust publishes it.
copyFileSync("/work/rust-library.html", "NOTICES-rust.html")

const line = "=".repeat(80)
let out = "NOTICES OF @unitex/rtex-engine\n"
for (const [name, note, text] of parts)
  out += `\n${line}\n${name}\n${line}\n\n${note ? `${note}\n\n` : ""}${text.trim()}\n`
for (const { text, users } of texts.values())
  out += `\n${line}\nRust crates: ${[...users].join(", ")}\n${line}\n\n${text.trim()}\n`
writeFileSync("NOTICES.txt", out)

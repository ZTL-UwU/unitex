/** Writes NOTICES.txt: the licences of what engine.sh and core.sh link. */
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const texlive = "/work/texlive"
const luatex = `${texlive}/texk/web2c/luatexdir`
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n")

/** A comment of a source file, from one text up to another. */
function excerpt(file, from, to) {
  const text = read(file)
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`No notice in ${file}`)
  return text.slice(start, end + to.length)
}

const parts = [
  [
    "LuaTeX, with parts of pdfTeX",
    "Copyright 1996-2026 Han The Thanh, Taco Hoekwater, Hans Hagen, Luigi Scarso and others. GPL 2 or later, changed by unitex: see luatex.patch.",
    read(`${texlive}/texk/web2c/pdftexdir/COPYINGv2`),
  ],
  [
    "LuaTeX's font loader, from FontForge",
    "",
    read(`${luatex}/luafontloader/fontforge/LICENSE`),
  ],
  [
    "MetaPost's library",
    "",
    excerpt(
      `${texlive}/texk/web2c/mplibdir/mp.w`,
      "This file is part of MetaPost",
      "more info."
    ).replaceAll("\n%", "\n"),
  ],
  ["Kpathsea", "", read(`${texlive}/texk/kpathsea/COPYING.LESSERv2`)],
  [
    "Lua 5.3",
    "",
    excerpt(
      `${texlive}/libs/lua53/lua53-src/src/lua.h`,
      "* Copyright (C)",
      "SOFTWARE."
    ),
  ],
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
  ["LuaSocket", "", read(`${luatex}/luasocket/LICENSE`)],
  ["LuaFileSystem", "", read(`${luatex}/luafilesystem/LICENSE`)],
  ["luaffi", "", read(`${luatex}/luaffi/LICENSE`)],
  [
    "Emscripten, musl, compiler-rt and libc++",
    "",
    `${read(`${process.env.EMSDK}/upstream/emscripten/LICENSE`)}\n\n${read(`${process.env.EMSDK}/upstream/emscripten/system/lib/libc/musl/COPYRIGHT`)}\n\n${read(`${process.env.EMSDK}/upstream/emscripten/system/lib/libcxx/LICENSE.TXT`)}`,
  ],
  [
    "realtime-tex",
    "Changed by unitex: see rtex.patch.",
    read("/work/rtex/LICENSE"),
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

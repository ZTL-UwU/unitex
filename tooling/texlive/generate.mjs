import { readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, basename } from "node:path"
import { engine, root, epoch } from "./engine.mjs"

// Lua seeds its tables from the clock. SOURCE_DATE_EPOCH only fixes TeX.
Date.now = () => epoch * 1000
const host = await engine(process.argv[2])
const paths = Object.keys(JSON.parse(readFileSync("files.json")))
// The format is made below, but kpathsea has to find it later.
const dirs = Map.groupBy([...paths, "web2c/lualatex.fmt"], dirname)
const ls = [
  "% ls-R -- filename database for kpathsea; do not change this line.",
]
for (const [dir, files] of dirs)
  ls.push("", "./" + dir + ":", ...files.map((path) => basename(path)))
writeFileSync("tree/ls-R", ls.join("\n") + "\n")
paths.push("ls-R")
const sizes = new Map(
  paths.map((path) => [root + "/" + path, statSync("tree/" + path).size])
)
const read = (path) => readFileSync("tree" + path.slice(root.length))
const format = root + "/web2c/lualatex.fmt"
const init = host.run(
  sizes,
  read,
  [],
  ["-ini", "-jobname=lualatex", "lualatex.ini"]
)
const fmt = init.readFile("/doc/lualatex.fmt")
writeFileSync("tree/web2c/lualatex.fmt", fmt)
sizes.set(format, fmt.length)
console.log("Format", fmt.length)
// Fonts whose caches go along. luaotfload names a cache after the font's file,
// whether a document asks for that or for the name of a family.
const fonts = paths.filter((path) =>
  /^fonts\/opentype\/public\/(lm|lm-math|tex-gyre|tex-gyre-math|fandol)\/.+\.otf$/.test(
    path
  )
)
const doc = String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}
\begin{document}
Test \textbf{bold} \emph{italic} \textsf{sans} \texttt{mono}
{\large Larger} {\small Smaller}
${fonts.map((path) => String.raw`\font\x="[${basename(path)}]"`).join("\n")}
\end{document}`
const fs = host.run(
  sizes,
  read,
  [["main.tex", doc]],
  ["-fmt=lualatex", "main.tex"]
)
const names =
  "/var/lib/texmf/luatex-cache/generic/names/luaotfload-names.lua.gz"
writeFileSync("names.gz", fs.readFile(names))
// Generated only from this release's files. The manifest pins both the engine and
// the index of the source fonts and cache objects.
const folder = "/var/lib/texmf/luatex-cache/generic/fonts/otl"
const caches = fs
  .readdir(folder)
  .filter((name) => name.endsWith(".luc"))
  .sort()
  .map((name) => folder + "/" + name)
const made = new Set(caches.map((path) => basename(path, ".luc")))
const lacking = fonts
  .map((path) => basename(path, ".otf").toLowerCase())
  .filter((name) => !made.delete(name))
if (lacking.length || made.size)
  throw new Error(`No cache of ${lacking.join()}, or others: ${[...made]}`)
for (const path of caches) {
  const data = fs.readFile(path)
  writeFileSync(basename(path), data)
  sizes.set(path, data.length)
}
console.log("Font caches", caches.length)
writeFileSync(
  "generated.json",
  JSON.stringify({ engine: host.hash, names, caches })
)
sizes.set(names, statSync("names.gz").size)
/** Runs a document with the caches, and gives the macro files that it reads. */
function runWarm(source) {
  const macros = new Set()
  const warm = host.run(
    sizes,
    (path) => {
      if (caches.includes(path)) return readFileSync(basename(path))
      if (path === names) return readFileSync("names.gz")
      if (/^\/texmf-dist\/tex\//.test(path)) macros.add(path)
      return read(path)
    },
    [["main.tex", source]],
    ["-fmt=lualatex", "main.tex"]
  )
  // Loading the cache neither reads the original OTF to parse it again nor
  // produces the Lua source that accompanies a newly compiled cache.
  const written = warm.readdir(folder).filter((name) => name.endsWith(".lua"))
  if (written.length)
    throw new Error("Rebuilt font caches: " + written.join(", "))
  return macros
}
runWarm(doc)
const common = runWarm(
  String.raw`\documentclass{article}\begin{document}Test\end{document}`
)
writeFileSync("common.json", JSON.stringify([...common].sort()))

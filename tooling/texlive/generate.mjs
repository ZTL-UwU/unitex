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
const doc = String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}
\begin{document}Test\end{document}`
const fs = host.run(
  sizes,
  read,
  [["main.tex", doc]],
  ["-fmt=lualatex", "main.tex"]
)
const names =
  "/var/lib/texmf/luatex-cache/generic/names/luaotfload-names.lua.gz"
writeFileSync("names.gz", fs.readFile(names))
writeFileSync("generated.json", JSON.stringify({ engine: host.hash, names }))
sizes.set(names, statSync("names.gz").size)
const common = new Set()
host.run(
  sizes,
  (path) => {
    if (path === names) return readFileSync("names.gz")
    if (/^\/texmf-dist\/tex\//.test(path)) common.add(path)
    return read(path)
  },
  [
    [
      "main.tex",
      String.raw`\documentclass{article}\begin{document}Test\end{document}`,
    ],
  ],
  ["-fmt=lualatex", "main.tex"]
)
writeFileSync("common.json", JSON.stringify([...common].sort()))

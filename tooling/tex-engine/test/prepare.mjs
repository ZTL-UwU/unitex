// Collect the files used by one trusted book, including settled auxiliary
// inputs. Unread TeX Live files still participate in directory listings.
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { gunzipSync } from "node:zlib"
import { bundle } from "../../texlive/lookup.mjs"
import { env, epoch, start } from "../texlive.mjs"

const [out, fixtures, folder, name, doc] = process.argv.slice(2)
const main = name === "hott" ? "hott-flat.tex" : "main.tex"
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (file) => readFileSync(join(folder, file))
const version = read("version").toString().trim()
const { engine } = JSON.parse(read(version))
const tl = bundle(version, engine, read, sha, gunzipSync)
const files = new Map()
for (const entry of readdirSync(doc, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile()) continue
  const path = join(entry.parentPath, entry.name)
  const key = relative(doc, path)
  if (key.startsWith(".git/") || key === main.replace(/tex$/, "pdf")) continue
  files.set("/doc/" + key, readFileSync(path))
}
const inputs = [...files]

// The engine's own format takes the place of the one in the TeX Live files.
// Whoever reads the fixture adds it again, so that a new one needs no new book.
const format = "/texmf-dist/web2c/lualatex.fmt"
const bytes = readFileSync(join(out, "lualatex.fmt"))
let log = ""
Date.now = () => epoch * 1000
const { default: create } = await import(join(out, "luatex.mjs"))
const m = start(
  create,
  new WebAssembly.Module(readFileSync(join(out, "luatex.wasm"))),
  {
    env,
    sizes: new Map([...tl.sizes, [format, bytes.length]]),
    read(path) {
      if (path === format) return bytes
      const data = tl.read(path)
      files.set(path, data)
      return data
    },
    print(line) {
      log = (log + "\n" + line).slice(-2500)
    },
  }
)
for (const [path, data] of inputs) {
  m.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")))
  m.FS.writeFile(path, data)
}
let status
try {
  status = m.callMain([
    "-no-shell-escape",
    "-halt-on-error",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-fmt=lualatex",
    main,
  ])
  // It waits after each page.
  while (m._host_waits()) m._host_go_on()
} catch (error) {
  if (error.name !== "ExitStatus") throw error
  status = error.status
}
if (status) throw Error(log)
process.exitCode = 0
writeFileSync(
  join(fixtures, name + ".json"),
  JSON.stringify({
    main,
    env,
    sizes: [...tl.sizes],
    files: Array.from(files, ([p, b]) => [p, b.length]),
  })
)
writeFileSync(join(fixtures, name + ".bin"), Buffer.concat([...files.values()]))

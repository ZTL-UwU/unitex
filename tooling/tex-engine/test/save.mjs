// Saves what the engine makes of a document: the list of every page, the PDF,
// and each font file that it reads. For the recordings of packages/preview.
//
//     node save.mjs OUT TEXLIVE_BUNDLE DOCUMENT.tex TO
//
// It makes the document twice, for references, with every file of its folder.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { bundle } from "../../texlive/lookup.mjs"
import { attach } from "../protocol.mjs"
import { env, epoch, start } from "../texlive.mjs"

const [out, folder, document, to] = process.argv.slice(2)
Date.now = () => epoch * 1000
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (name) => readFileSync(join(folder, name))
const version = read("version").toString().trim()
const { engine } = JSON.parse(read(version))
const files = bundle(version, engine, read, sha, gunzipSync)
const { default: create } = await import(pathToFileURL(join(out, "luatex.mjs")))
const module = new WebAssembly.Module(readFileSync(join(out, "luatex.wasm")))
const format = readFileSync(join(out, "lualatex.fmt"))
const path = "/texmf-dist/web2c/lualatex.fmt"
const sizes = new Map(files.sizes).set(path, format.length)
const lua = join(import.meta.dirname, "../tex")
const name = basename(document, ".tex")
// The class may save boxes, so the lists have to know of them before it.
const before = String.raw`\directlua{dofile("page-list.lua")}\AddToHook{begindocument/end}{\directlua{dofile("pages.lua")}}`

const fonts = new Map()
let kept = []
let lists, pdf
for (let pass = 0; pass < 2; pass++) {
  let log = ""
  const m = start(create, module, {
    env,
    sizes,
    read(p) {
      if (p === path) return format
      const bytes = files.read(p)
      if (p.startsWith("/texmf-dist/fonts/")) fonts.set(p, bytes)
      return bytes
    },
    print: (line) => (log += line + "\n"),
  })
  const put = (from) => {
    for (const file of readdirSync(from, {
      recursive: true,
      withFileTypes: true,
    })) {
      const at = join(file.parentPath, file.name).slice(from.length)
      if (file.isDirectory()) m.FS.mkdirTree("/doc" + at)
      else m.FS.writeFile("/doc" + at, readFileSync(from + at))
    }
  }
  put(join(dirname(document), "."))
  put(lua)
  m.FS.writeFile("/doc/main.tex", before + readFileSync(document))
  for (const [file, bytes] of kept) m.FS.writeFile(file, bytes)
  lists = []
  const api = attach(m, {
    trustLua: () => true,
    onPage: ({ bytes }) => lists.push(Buffer.from(bytes)),
  })
  let result = api.step([
    "-no-shell-escape",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-fmt=lualatex",
    "-jobname=" + name,
    "main.tex",
  ])
  while (result.reason !== "end") result = api.step()
  assert.equal(result.status, 0, log.slice(-1500))
  process.exitCode = 0
  kept = m.FS.readdir("/doc")
    .filter(
      (file) => file.startsWith(name + ".") && /\.(aux|out|toc)$/.test(file)
    )
    .map((file) => ["/doc/" + file, m.FS.readFile("/doc/" + file)])
  pdf = m.FS.readFile(`/doc/${name}.pdf`)
}

mkdirSync(join(to, "pages"), { recursive: true })
lists.forEach((bytes, i) =>
  writeFileSync(join(to, `pages/${i + 1}.bin`), bytes)
)
writeFileSync(join(to, "document.pdf"), pdf)
for (const [file, bytes] of fonts) {
  mkdirSync(join(to, dirname(file)), { recursive: true })
  writeFileSync(join(to, file), bytes)
}
console.log(name, lists.length, "pages")

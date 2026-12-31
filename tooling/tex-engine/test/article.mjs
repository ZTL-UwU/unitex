// With the pinned format and TeX Live, exercise two invisible changes to
// page four. The test allowlist comes from a known, fixed article only.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { bundle } from "../../texlive/lookup.mjs"
import { attach } from "../protocol.mjs"
import { env, epoch, start } from "../texlive.mjs"

const [out, folder] = process.argv.slice(2)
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
const tex = String.raw
const refused = 131072,
  include = 262144,
  error = 524288
const risks = refused | include | error
const known = new Set()
function article({
  first = "",
  second = "",
  fourth = "",
  learn = false,
  extra = "",
  status = 0,
} = {}) {
  let log = ""
  const m = start(create, module, {
    env,
    sizes,
    read: (p) => (p === path ? format : files.read(p)),
    print: (line) => {
      log += line + "\n"
    },
  })
  m.FS.writeFile(
    "main.tex",
    tex`\documentclass{article}
\begin{document}
${first}
First.\newpage
${second}
Second.\newpage
Third.\newpage
Fourth. ${fourth}\newpage
Fifth.
\end{document}
`
  )
  const masks = [],
    errors = []
  const api = attach(m, {
    trustLua(c) {
      const key = JSON.stringify([c.kind, c.name, sha(c.bytes), c.callers])
      if (learn) known.add(key)
      return (
        known.has(key) ||
        (c.kind === "direct" && new TextDecoder().decode(c.bytes) === extra)
      )
    },
    onRecord: (r) => {
      masks.push(r.risks & risks)
      errors.push(r.errors)
    },
  })
  let result = api.step([
    "-no-shell-escape",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-fmt=lualatex",
    "main.tex",
  ])
  while (result.reason !== "end") result = api.step()
  assert.equal(result.status, status, log.slice(-1500))
  process.exitCode = 0
  masks.push(result.tail.close.risks & risks)
  errors.push(result.tail.close.errors)
  return { masks, errors, pdf: sha(m.FS.readFile("main.pdf")) }
}

article({ learn: true })
assert.ok(known.size > 100)
assert.deepEqual(article().masks, [0, 0, 0, 0, 0, 0])
for (const kind of ["alias", "callback"]) {
  const pair = ["A", "B"].map((word) =>
    kind === "alias"
      ? article({
          first: tex`\expandafter\let\expandafter\remember\csname directl\string ua\endcsname`,
          second: tex`\remember{savedword="${word}"}`,
          fourth: tex`\remember{tex.sprint(savedword)}`,
        })
      : article({
          first: tex`\csname directl\string ua\endcsname{local n=0
      luatexbase.add_to_callback("pre_linebreak_filter",function(h)
        n=n+1
        if n==4 then
          for g in node.traverse_id(node.id("glyph"),h) do
            g.char=string.byte("${word}") break
          end
        end
        return h
      end,"example")}`,
        })
  )
  assert.notEqual(pair[0].pdf, pair[1].pdf)
  for (const { masks } of pair)
    assert.deepEqual(masks, [
      kind === "alias" ? 0 : refused,
      refused,
      refused,
      refused,
      refused,
      refused,
    ])
}
const extra = "pdf.includefont(font.current())"
assert.deepEqual(
  article({ first: tex`\directlua{${extra}}`, extra }).masks,
  Array(6).fill(include)
)
{
  const { masks, errors } = article({
    second: tex`\undefinedcommand`,
    fourth: tex`\undefinedcommand\undefinedcommand`,
    status: 1,
  })
  assert.deepEqual(masks, [0, error, error, error, error, error])
  assert.deepEqual(errors, [0, 1, 1, 3, 3, 3])
}
console.log("Trusted article, hidden Lua, PDF font and errors OK")

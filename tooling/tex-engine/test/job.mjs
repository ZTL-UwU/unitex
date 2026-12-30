import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { attach } from "../protocol.mjs"
import { source } from "../sources.mjs"

// Seed before comparing state from independently initialized modules.
Date.now = () => 1772323200000
const out = process.argv[2]
const read = (name) => readFileSync(join(out, name))
const { default: create } = await import(pathToFileURL(join(out, "luatex.mjs")))
const module = new WebAssembly.Module(read("luatex.wasm"))
const encode = (s) => new TextEncoder().encode(s)
const tex = String.raw
const init = tex`\catcode"7B=1 \catcode"7D=2
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1 \setrandomseed 12345
`
export const page = tex`\shipout\hbox{\vrule width 10pt height 20pt}`
export const pause = tex`\directlua{tex.host_wait()}\relax`

export function job(body, inputs = {}, options = {}) {
  const log = [],
    pages = [],
    records = [],
    paragraphs = [],
    sources = new Map()
  const print = (l) => log.push(l)
  const m = create({
    thisProgram: "/bin/luahbtex",
    print,
    printErr: print,
    stdin: () => null,
    instantiateWasm: (imports, done) =>
      done(new WebAssembly.Instance(module, imports), module),
    preRun: [
      (m) =>
        Object.assign(m.ENV, {
          TEXINPUTS: ".",
          LUAINPUTS: ".",
          buf_size: "65536",
          SOURCE_DATE_EPOCH: "1",
        }),
    ],
  })
  const { FS } = m
  FS.mkdir("/bin")
  FS.writeFile("/bin/luahbtex", "")
  FS.mkdir("/doc")
  FS.chdir("/doc")
  function set(name, s) {
    const bytes = typeof s === "string" ? encode(s) : s
    FS.writeFile(name, bytes)
    if (name.endsWith(".tex")) sources.set("/doc/" + name, source(bytes))
  }
  set("main.tex", init + body + "\n\\end\n")
  for (const [path, s] of Object.entries(inputs)) set(path, s)
  const api = attach(m, {
    sources,
    trustLua: () => true, // Fixed fixtures. Refusal tests override this.
    onPage: (p) => pages.push(p),
    onParagraph: (p) => paragraphs.push(p),
    onRecord: (r) => records.push(r),
    ...options,
  })
  let args = [
    "--ini",
    "--interaction=nonstopmode",
    "--halt-on-error",
    "main.tex",
  ]
  function step(reason) {
    const r = api.step(args)
    args = undefined
    assert.equal(r.reason, reason, log.join("\n"))
    assert.ok(!r.status, log.join("\n"))
    return r
  }
  return { m, FS, sources, api, step, log, pages, records, paragraphs }
}

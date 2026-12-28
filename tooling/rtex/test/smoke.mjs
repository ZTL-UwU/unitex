import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { attach, insert, marks } from "../protocol.mjs"
import { move, source } from "../sources.mjs"

const out = process.argv[2]
const read = (name) => readFileSync(join(out, name))
const { default: create } = await import(pathToFileURL(join(out, "live.mjs")))
const module = new WebAssembly.Module(read("live.wasm"))
const encode = (s) => new TextEncoder().encode(s)
const tex = String.raw
const init = tex`\catcode"7B=1 \catcode"7D=2
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1
`
const page = tex`\shipout\hbox{\vrule width 10pt height 20pt}`
const pause = tex`\directlua{tex.host_wait()}\relax`

function job(body, inputs = {}, options = {}) {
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
    const bytes = encode(s)
    FS.writeFile(name, bytes)
    if (name.endsWith(".tex")) sources.set("/doc/" + name, source(bytes))
  }
  set("main.tex", init + body + "\n\\end\n")
  for (const [path, s] of Object.entries(inputs)) set(path, s)
  const api = attach(m, {
    sources,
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

// Neither a nearby scalar store nor zero-filled memory should hide a
// missing host mark in the middle of a long read.
{
  const j = job(page, { blob: "A".repeat(4000), "line.tex": "B".repeat(4000) })
  const { m, FS } = j
  const p = m._malloc(4096)
  const stream = FS.open("blob", "r")
  marks(m).fill(0)
  assert.equal(FS.read(stream, m.HEAPU8, p, 4000), 4000)
  assert.equal(marks(m)[(p + 2048) >>> 8], 1)
  FS.close(stream)
  const input = FS.open("line.tex", "r")
  marks(m).fill(0)
  assert.equal(m.sourceLine(input.fd, p, 4096, 0), 4000)
  assert.equal(marks(m)[(p + 2048) >>> 8], 1)
  FS.close(input)
  m._free(p)
}

// A source position is a line boundary, including an unterminated EOF.
const lines = (s) => source(encode(s))
assert.deepEqual(lines("a\r\nb\rc\n\nlast").starts, [0, 3, 5, 7, 8, 12])
assert.deepEqual(lines("").starts, [0])
assert.throws(() => move(lines("a\nb\n"), lines("x\nb\n"), 1), /buffered/)
assert.equal(move(lines("a\nb\n"), lines("x\nb\n"), 2), 2)
assert.equal(move(lines("a\nb\n"), lines("a\nx\n"), 1), 1)

{
  const input = tex`% before
${pause}\message{CHILD-\the\inputlineno}
\message{LAST-\the\inputlineno}`
  const j = job(
    tex`% before
\input empty.tex \input child.tex \message{PARENT-\the\inputlineno}
${page}`,
    { "child.tex": input.replaceAll("\n", "\r\n"), "empty.tex": "" }
  )
  j.step("explicit")
  const { m, api, sources } = j
  const saved = api.save()
  marks(m).fill(0)
  const heap = m.HEAPU8.slice()
  j.step("page")
  assert.match(
    j.FS.readFile("main.log", { encoding: "utf8" }),
    /CHILD-2.*LAST-3.*PARENT-5/s
  )
  assert.ok(saved.streams.some((x) => x?.file && x.s.fd === null))
  const dirty = marks(m)
  for (let i = 0; i < dirty.length; i++)
    if (dirty[i]) m.HEAPU8.set(heap.subarray(i * 256, i * 256 + 256), i * 256)
  dirty.fill(0)
  assert.equal(Buffer.compare(heap, m.HEAPU8), 0, "all writes were marked")
  for (const [path, file] of sources)
    sources.set(
      path,
      lines("% inserted\r\n" + new TextDecoder().decode(file.bytes))
    )
  api.restore(saved)
  for (const x of saved.streams) if (x) assert.equal(x.s.fd, x.fd)
  insert(m, tex`\gdef\newvalue{RESTORED}\message{\newvalue}\relax`)
  j.log.length = 0
  j.step("page")
  assert.match(
    j.FS.readFile("main.log", { encoding: "utf8" }),
    /RESTORED.*CHILD-3.*LAST-4.*PARENT-6/s
  )
}

{
  const j = job(
    tex`\input long.tex
\ifcsname absentXYZ\endcsname\errmessage{unexpected}\fi
\def\assigned{A}\edef\readback{\assigned}
\directlua{tex.host_list("lines",73,true)}\relax
\immediate\openout1=main.toc \immediate\write1{first}
${page}
\immediate\closeout1 \immediate\openout1=main.toc \immediate\write1{second}
\edef\readagain{\assigned}\def\assigned{B}
${page}
\immediate\write1{closing}\immediate\closeout1`,
    { "main.toc": "old", "long.tex": "%" + "x".repeat(16000) + "\r\n\\relax" },
    { onLine: (p, n) => p.endsWith("/long.tex") && n === 2 }
  )
  j.step("line")
  j.step("paragraph")
  assert.equal(j.paragraphs[0].tag, 73)
  assert.equal(j.records.length, 0)
  j.step("page")
  assert.equal(j.m._host_waits(), 16)
  assert.equal(j.records.length, 1)
  assert.ok(j.pages[0].missing.includes("absentXYZ"))
  j.step("page")
  const rows = j.records.map((r) =>
    r.rows.find((row) => row.key === "assigned")
  )
  assert.equal(rows[0].flags & 6, 6)
  assert.equal(rows[1].flags, 7)
  assert.notEqual(rows[0].lo, rows[1].lo)
  const tail = j.step("end")
  const chunks = [...j.pages, tail].map((x) =>
    x.writes.filter((w) => w.path.endsWith(".toc"))
  )
  assert.deepEqual(
    chunks.map((c) =>
      c.map((w) => [
        w.generation,
        w.truncate || new TextDecoder().decode(w.bytes),
      ])
    ),
    [
      [
        [1, true],
        [1, "first\n"],
      ],
      [
        [2, true],
        [2, "second\n"],
      ],
      [[2, "closing\n"]],
    ]
  )
}

function pending(name) {
  const j =
    job(tex`\setbox1=\hbox{\pdfextension startlink goto name {${name}}\vrule width 5pt height 8pt\pdfextension endlink}
${page}
\shipout\hbox{\box1\pdfextension dest name {target} xyz}`)
  j.step("page")
  j.step("page")
  assert.equal(j.pages[1].links[0].to.destination, name)
  assert.equal(j.pages[1].destinations[0].name, "target")
  return j.records[0].rows
}
const left = pending("target"),
  right = pending("change")
assert.ok(
  left.some(
    (v, i) => v.flags & 2 && v.key === right[i]?.key && v.lo !== right[i].lo
  ),
  "link in saved box"
)

for (const code of [
  "globalvalue=42",
  'callback.register("stop_run",function() end) callback.register("stop_run",nil)',
]) {
  const j = job(tex`\def\hidden{\directlua{${code}}}\hidden ${page}`)
  j.step("page")
  assert.ok(j.records[0].risks & 1)
  if (code.startsWith("callback")) {
    assert.ok(j.records[0].risks & 2)
    assert.deepEqual(
      j.pages[0].callbacks.map((c) => c.name),
      ["stop_run", "stop_run"]
    )
  }
}

// Hold all non-PDF input state fixed at the comparison point. A still
// unresolved reference and a changed bookmark must survive another page.
function prefix(title, target, defined) {
  const j = job(tex`\pdfextension outline goto name {${target}} {${title}}
\shipout\hbox{\pdfextension dest name {${defined}} xyz\vrule width 5pt height 8pt}
${page}`)
  j.step("page")
  j.step("page")
  return j.records[1].boundary
}
const original = prefix("abc", "one", "one")
assert.notDeepEqual(original, prefix("xyz", "one", "one"), "outline title")
assert.notDeepEqual(
  original,
  prefix("abc", "two", "one"),
  "referenced destination"
)
assert.notDeepEqual(
  original,
  prefix("abc", "one", "two"),
  "defined destination"
)

assert.equal(process.exitCode ?? 0, 0)
assert.throws(
  () =>
    job(tex`\openin1=read.tex \read1 to\value`, { "read.tex": "abc\n" }).step(
      "end"
    ),
  /^Error: Cannot checkpoint a registered source opened with openin/
)
assert.throws(
  () => job("%" + "x".repeat(70000)).step("end"),
  /exceeds TeX buffer/
)
// Emscripten sets the Node exit code on the two expected exceptions above.
process.exitCode = 0
console.log("Live engine smoke tests passed")

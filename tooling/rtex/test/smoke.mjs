import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { attach, insert, marks } from "../protocol.mjs"
import { move, source } from "../sources.mjs"

// Seed before comparing state from independently initialized modules.
Date.now = () => 1772323200000
const out = process.argv[2]
const read = (name) => readFileSync(join(out, name))
const { default: create } = await import(pathToFileURL(join(out, "live.mjs")))
const module = new WebAssembly.Module(read("live.wasm"))
const encode = (s) => new TextEncoder().encode(s)
const tex = String.raw
const init = tex`\catcode"7B=1 \catcode"7D=2
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1 \setrandomseed 12345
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

// Compare only the state affected by each assignment. Differences in
// consumption, TeX's log and unrelated names must not satisfy these tests.
function atPage(body, inputs) {
  const j = job(body + "\n" + page, inputs)
  j.step("page")
  assert.equal(j.records.length, 1)
  const rec = j.records[0]
  assert.equal(rec.risks & ~3, 0, body)
  return rec
}

{
  const input = tex`\setbox1=\hbox{\write1{before}} \lccode65=97 `
  const first = atPage(input)
  const second = atPage(input)
  assert.deepEqual(first.rows, second.rows)
  assert.deepEqual(first.boundary, second.boundary)
}

const slot = (r, id) => r.rows.find((row) => row.key === id)

// Changing a language parameter must affect the boundary even if its
// first observable use is in an immediate write on a later page.
for (const parameter of [
  tex`\prehyphenchar`,
  tex`\posthyphenchar`,
  tex`\preexhyphenchar`,
  tex`\postexhyphenchar`,
  tex`\hyphenationmin`,
]) {
  function observe(value) {
    const j = job(tex`\immediate\openout1=lang.aux
\language=2 ${parameter}=${value} \language=0
${page}
\language=2 \immediate\write1{\the${parameter}}
\immediate\closeout1
${page}`)
    j.step("page")
    j.step("page")
    assert.equal(j.FS.readFile("lang.aux", { encoding: "utf8" }), value + "\n")
    assert.equal(j.records[0].risks & ~3, 0)
    return j.records[0].boundary
  }
  assert.notDeepEqual(observe(45), observe(46), parameter)
}

{
  const initial = tex`\language=2 \prehyphenchar=45 `
  const reset = tex`\language=2 \prehyphenchar=46 \prehyphenchar=45 `
  assert.deepEqual(atPage(initial).boundary, atPage(reset).boundary)
}

{
  const j =
    job(tex`\directlua{f=font.define({name="test",characters={[65]={width=5}}})}
${page}
\directlua{font.addcharacters(f,{characters={[66]={width=7}}})}
${page}`)
  j.step("page")
  j.step("page")
  const [before, after] = j.records.map((r) => slot(r, 0xc0000001))
  assert.equal(after?.flags, 15)
  assert.notDeepEqual(before, after)
}

// The font has already been emitted on page one. Changing it through
// Lua must emit a fresh row even if the font ID and name are unchanged.
for (const field of [
  "width",
  "height",
  "depth",
  "italic",
  "kerns",
  "ligatures",
]) {
  function replace(value) {
    const data =
      field === "kerns"
        ? `{[66]=${value}}`
        : field === "ligatures"
          ? `{[66]={char=${value}}}`
          : value
    const j =
      job(tex`\directlua{f=font.define({name="test",characters={[65]={width=5}}})}
${page}
\directlua{font.setfont(f,{name="test",characters={[65]={${field}=${data}}}})}
${page}`)
    j.step("page")
    j.step("page")
    const rows = j.records.map((r) => slot(r, 0xc0000001))
    for (const row of rows) assert.equal(row?.flags, 15, field)
    return rows[1]
  }
  assert.notDeepEqual(replace(67), replace(68), field)
}

for (const index of [0, 1, 100000000]) {
  const j =
    job(tex`\setbox1=\hbox{}\directlua{local r=node.new("rule","image") r.index=${index} tex.box[1].list=r}
${page}`)
  j.step("page")
  assert.ok(j.records[0].risks & 16384, "missing image " + index)
}

const boxOne = (code) => slot(atPage(code), 267743)
for (const [left, right] of [
  [tex`\pdfextension linkstate 0`, tex`\pdfextension linkstate 1`],
  [
    tex`\pdfextension obj {a}\pdfextension obj {b}\pdfextension refobj 1 `,
    tex`\pdfextension obj {a}\pdfextension obj {b}\pdfextension refobj 2 `,
  ],
  [tex`\write1{labelAB}`, tex`\write1{labelBA}`],
  [tex`\write1{same}`, tex`\write2{same}`],
  [tex`\openout1=aa.aux `, tex`\openout1=bb.aux `],
  [tex`\closeout1`, tex`\closeout2`],
  [tex`\special{ab}`, tex`\special{ba}`],
  [tex`\vadjust{\hrule height 19pt}`, tex`\vadjust{\hrule height 91pt}`],
  [
    tex`\discretionary penalty 19 {}{}{}`,
    tex`\discretionary penalty 91 {}{}{}`,
  ],
  [tex`\hbox dir TLT{}`, tex`\hbox dir TRT{}`],
  [tex`\textdir TLT\relax`, tex`\textdir TRT\relax`],
  [
    tex`\vbox{\directlua{local b=node.new("boundary",1) b.value=19 node.write(b)}}`,
    tex`\vbox{\directlua{local b=node.new("boundary",1) b.value=91 node.write(b)}}`,
  ],
  [tex`\pdfextension literal{ab}`, tex`\pdfextension literal{ba}`],
  [
    tex`\pdfextension annot width 1pt {ab}`,
    tex`\pdfextension annot width 1pt {ba}`,
  ],
  [
    tex`\pdfextension setmatrix{1 0 0 2}`,
    tex`\pdfextension setmatrix{2 0 0 1}`,
  ],
  [tex`\pdfextension dest name{ab} xyz`, tex`\pdfextension dest name{ba} xyz`],
]) {
  const sample = (code) => boxOne(tex`\setbox1=\hbox{${code}}`)
  assert.notDeepEqual(sample(left), sample(right), left)
}

// Build nodes in an already packed box so their dimensions cannot
// indirectly change the digest via the containing box.
for (const [kind, field] of [
  ["local_par", "pen_inter"],
  ["math", "surround"],
  ["margin_kern", "width"],
  ["rule", "left"],
  ["rule", "right"],
  ["glyph", "data"],
  ["unset", "width"],
]) {
  const sample = (x) =>
    boxOne(
      tex`\setbox1=\hbox{}\directlua{local b=node.new("${kind}") b.${field}=${x} tex.box[1].list=b}`
    )
  assert.notDeepEqual(sample(19), sample(91), kind + "." + field)
}
const font = tex`\directlua{tex.definefont("test",font.define({name="foo",characters={[65]={width=5,next=66}}}))}`
assert.ok(slot(atPage(font), 65552).flags & 2)
for (const [id, code, a, b] of [
  [0x40000001, font + tex`\lpcode\test65=`, 1, 2],
  [0x40000001, font + tex`\rpcode\test65=`, 1, 2],
  [0x40000001, font + tex`\efcode\test65=`, 1, 2],
  [0x40000001, font + tex`\tagcode\test65=`, 0, -2],
  [1, tex`\lccode65=`, 79, 97],
  [2, tex`\uccode65=`, 79, 97],
  [3, tex`\sfcode65=`, 1000, 3000],
  [4, tex`\mathcode65=`, 65, 66],
  [4, tex`\Umathcode65=0 0 `, 65, 66],
  [5, tex`\delcode65=`, 65, 66],
  [5, tex`\Udelcode65=0 `, 65, 66],
  [
    6,
    tex`\directlua{tex.definefont("test",font.define({name="foo",characters={}}))}\textfont`,
    tex`1=\test`,
    tex`2=\test`,
  ],
  [0x20000, tex`\hjcode65=`, 79, 97],
  [
    0x10001,
    tex`\catcode64=`,
    tex`11 \savecatcodetable1`,
    tex`12 \savecatcodetable1`,
  ],
  [0x40000000, tex`\fontdimen1\nullfont=`, "10pt", "20pt"],
  [0x40000000, tex`\hyphenchar\nullfont=`, 45, 46],
  [0x40000000, tex`\skewchar\nullfont=`, 45, 46],
]) {
  const sample = (value) => slot(atPage(code + value + " "), 0x80000000 + id)
  const before = sample(a),
    after = sample(b)
  assert.equal(before?.flags, 15, code)
  assert.equal(after?.flags, 15, code)
  assert.notDeepEqual(before, after, code)
}

{
  const j = job(tex`\catcode64=12 \lccode65=65 \sfcode65=1000 ${page}
{\catcode64=11 \lccode65=97 \sfcode65=2000 ${page}}
${page}`)
  for (let i = 0; i < 3; i++) j.step("page")
  for (const id of [1, 3, 0x10000]) {
    const [before, local, restored] = j.records.map((r) =>
      slot(r, 0x80000000 + id)
    )
    assert.notDeepEqual(before, local)
    assert.deepEqual(before, restored)
  }
}
for (const [a, b] of [
  [tex`\setbox1=\hbox{\spacefactor=19 `, tex`\setbox1=\hbox{\spacefactor=91 `],
  [
    tex`\catcode35=6 \halign{#\kern19pt\cr \noalign{`,
    tex`\catcode35=6 \halign{#\kern91pt\cr \noalign{`,
  ],
  [
    tex`\setbox1=\hbox{\vrule width 1pt}\saveboxresource1`,
    tex`\setbox1=\hbox{\vrule width 2pt}\saveboxresource1`,
  ],
  [
    tex`\vsize=100pt \maxdepth=1pt \hrule \penalty0 \maxdepth=0pt `,
    tex`\vsize=100pt \maxdepth=2pt \hrule \penalty0 \maxdepth=0pt `,
  ],
  [tex`\setrandomseed 1`, tex`\setrandomseed 2`],
  [tex`\immediate\openout1=test.aux `, tex`\immediate\openout2=test.aux `],
  [
    tex`\edef\stack{\pdffeedback colorstackinit page direct {1 g}}`,
    tex`\edef\stack{\pdffeedback colorstackinit page direct {0 g}}`,
  ],
  [tex`\pdfextension obj {abc}`, tex`\pdfextension obj {xyz}`],
  [tex`\begingroup\aftergroup\a`, tex`\begingroup\aftergroup\b`],
]) {
  assert.notDeepEqual(atPage(a).boundary, atPage(b).boundary, a)
}
for (const code of [tex`\openin1=`, tex`\immediate\openout1=`]) {
  const sample = (path) =>
    atPage(code + path + " ", { "a.txt": "a", "b.txt": "b" }).streams
  assert.notDeepEqual(sample("a.txt"), sample("b.txt"))
}
for (const [body, flag] of [
  [tex`\setbox1=\hbox{\latelua{a=1}}`, 32],
  [
    tex`\setbox1=\hbox{}\directlua{tex.box[1].list=node.new("whatsit","user_defined")}`,
    64,
  ],
  [tex`\setbox1=\hbox{\pdfextension thread name {a}}`, 128],
  [tex`\setbox1=\hbox{}\directlua{tex.box[1].list=node.new("noad")}`, 256],
  [tex`\hyphenation{ex-am-ple}`, 512],
  [tex`\pdfextension obj file {external.dat}`, 1024],
]) {
  const j = job(body + "\n" + page)
  j.step("page")
  assert.ok(j.records[0].risks & flag, body)
}
for (const change of [
  tex`\wd0=9pt`,
  tex`\ht0=9pt`,
  tex`\dp0=9pt`,
  tex`\setbox2=\box0`,
]) {
  const j = job(tex`\setbox0=\hbox{\vrule width 5pt height 5pt} ${page}
${change} ${page}`)
  j.step("page")
  j.step("page")
  const box = slot(j.records[1], 267742)
  assert.equal(box?.flags, 7, change)
}

{
  const j = job(
    tex`\setbox1=\hbox{\vrule}
\setbox2=\hbox{\vrule}
\directlua{tex.host_list("lines",7,true) tex.shipout(1) tex.shipout(2)}`,
    {},
    {
      onLine: (_, n) => n === 6,
    }
  )
  const r = j.step("page")
  assert.deepEqual(r.reasons, ["line", "paragraph", "page"])
  assert.equal(j.pages.length, 2)
  assert.equal(j.records.length, 1)
  assert.ok(j.records[0].risks & 16)
}

// A closed file leaves a hole that a pseudo-input and its nested real file
// can occupy. Moving that real input must skip the pseudo-input entirely.
{
  const j = job(tex`\input a.tex \scantokens{\input b.tex } ${page}`, {
    "a.tex": "% no text",
    "b.tex": tex`${pause}\message{MOVED-\the\inputlineno}`,
  })
  j.step("explicit")
  const state = j.api.save()
  j.sources.set(
    "/doc/b.tex",
    lines(
      "% new\n" + new TextDecoder().decode(j.sources.get("/doc/b.tex").bytes)
    )
  )
  j.api.restore(state)
  j.step("page")
  assert.match(j.FS.readFile("main.log", { encoding: "utf8" }), /MOVED-2/)
}
{
  const j = job(tex`\input twice.tex ${page}`, {
    "twice.tex": tex`\ifdefined\entered
${pause}
\else\def\entered{}\input twice.tex \fi`,
  })
  j.step("explicit")
  const state = j.api.save()
  const inner = state.streams.filter((x) => x?.path === "/doc/twice.tex")
  assert.deepEqual(inner.map((x) => x.line).sort(), [2, 3])
  j.api.restore(state)
  j.step("page")
}
{
  const { m, FS } = job(page, { "two.tex": "first\nsecond" })
  const p = m._malloc(12)
  let fd
  for (let i = 0; i < 2; i++) {
    const handle = FS.open("two.tex", "r")
    if (i) assert.equal(handle.fd, fd)
    fd = handle.fd
    assert.equal(m.sourceLine(fd, p, 12, 0), 5)
    FS.close(handle)
  }
  m._free(p)
}

assert.equal(move(lines("x\nx\ny\n"), lines("x\nx\nx\ny\n"), 2), 2)
assert.equal(move(lines("a\nb\n"), lines("a\nnew\nb\n"), 1), 1)
assert.throws(() => move(lines("a\nb"), lines("a\nbc"), 2), /buffered/)

{
  const j = job(page)
  const uri = (value, extra = "") => {
    const data = encode(
      "/Subtype/Link/A<</Type/Action/S/URI/URI(" + value + ")" + extra + ">>"
    )
    const p = j.m._malloc(data.length)
    j.m.HEAPU8.set(data, p)
    j.m.event(5, p, data.length, 1, 2, 3, 4)
    j.m._free(p)
    j.m.event(3, 0, 0, 1)
    return j.pages.at(-1)
  }
  for (const [input, expected] of [
    ["TeX_(software)", "TeX_(software)"],
    [tex`\303\251`, "é"],
    [tex`\n\r\t\b\f\q\(\)\\`, "\n\r\t\b\fq()\\"],
    ["a\\\r\nb", "ab"],
  ])
    assert.equal(uri(input).links[0].to.url, expected)
  for (const extra of [
    "/Next<</S/JavaScript>>",
    "/IsMap true",
    "/URI(other)",
    "/Type/Action",
  ]) {
    const p = uri("https://example.org", extra)
    assert.equal(p.links.length, 0)
    assert.equal(p.unsupported.length, 1)
  }
}

// Force memory growth while suspended. Restore the old image by block,
// treating any new blocks as zero-filled. A saved view is now detached.
{
  const j = job(pause + "\n" + page)
  j.step("explicit")
  const { m, api } = j
  const saved = api.save()
  marks(m).fill(0)
  const before = m.HEAPU8.slice()
  const p = m._malloc(before.length)
  assert.ok(p)
  assert.ok(m.HEAPU8.length > before.length)
  const last = p + before.length - 1
  m.HEAPU8[last] = 123
  m.markBytes(last, 1)
  const dirty = marks(m)
  for (let i = 0; i < dirty.length; i++)
    if (dirty[i]) {
      const start = i * 256
      if (start < before.length)
        m.HEAPU8.set(before.subarray(start, start + 256), start)
      else m.HEAPU8.fill(0, start, start + 256)
    }
  dirty.fill(0)
  assert.equal(m.HEAPU8[last], 0)
  assert.equal(Buffer.compare(before, m.HEAPU8.subarray(0, before.length)), 0)
  api.restore(saved)
  j.step("page")
}

// Even when a consumer throws, no subsequent event may inherit that page.
{
  let seen
  const j = job(
    page,
    {},
    {
      onPage: (p) => {
        if (!seen) {
          seen = p
          throw Error("consumer")
        }
        seen = p
      },
    }
  )
  j.m.event(1, 0, 0)
  assert.throws(() => j.m.event(3, 0, 0, 1), /consumer/)
  assert.equal(seen.missing.length, 1)
  j.m.event(3, 0, 0, 2)
  assert.equal(seen.missing.length, 0)
}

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

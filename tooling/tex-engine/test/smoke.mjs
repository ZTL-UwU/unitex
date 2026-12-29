import assert from "node:assert/strict"
import { shiftBookmarks, repairList } from "./repairs.mjs"
import { differences } from "./reuse.mjs"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { attach, insert, marks } from "../protocol.mjs"
import { move, source } from "../sources.mjs"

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
    const bytes = typeof s === "string" ? encode(s) : s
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
// unresolved reference and a changed destination must survive another page
// in boundary; an outline title only changes what the final PDF sees.
function prefix(title, target, defined) {
  const j = job(tex`\pdfextension outline goto name {${target}} {${title}}
\shipout\hbox{\pdfextension dest name {${defined}} xyz\vrule width 5pt height 8pt}
${page}`)
  j.step("page")
  j.step("page")
  return j.records[1]
}
const original = prefix("abc", "one", "one")
const retitled = prefix("xyz", "one", "one")
assert.deepEqual(
  original.boundary,
  retitled.boundary,
  "outline title stays out of page boundary"
)
assert.notDeepEqual(
  original.pdfFinal,
  retitled.pdfFinal,
  "outline title changes final PDF digest"
)
assert.notDeepEqual(
  original.boundary,
  prefix("abc", "two", "one").boundary,
  "referenced destination"
)
assert.notDeepEqual(
  original.boundary,
  prefix("abc", "one", "two").boundary,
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
    tex`\vsize=100pt \maxdepth=1pt \hrule \penalty0 \maxdepth=0pt `,
    tex`\vsize=100pt \maxdepth=2pt \hrule \penalty0 \maxdepth=0pt `,
  ],
  [tex`\setrandomseed 1`, tex`\setrandomseed 2`],
  [tex`\immediate\openout1=test.aux `, tex`\immediate\openout2=test.aux `],
  [
    tex`\edef\stack{\pdffeedback colorstackinit page direct {1 g}}`,
    tex`\edef\stack{\pdffeedback colorstackinit page direct {0 g}}`,
  ],
  [tex`\begingroup\aftergroup\a`, tex`\begingroup\aftergroup\b`],
]) {
  assert.notDeepEqual(atPage(a).boundary, atPage(b).boundary, a)
}
assert.notDeepEqual(
  slot(
    atPage(
      tex`\setbox1=\hbox{\vrule width 1pt}\saveboxresource1\setbox2=\hbox{\useboxresource\lastsavedboxresourceindex}`
    ),
    267744
  ),
  slot(
    atPage(
      tex`\setbox1=\hbox{\vrule width 2pt}\saveboxresource1\setbox2=\hbox{\useboxresource\lastsavedboxresourceindex}`
    ),
    267744
  ),
  "pending box resource content"
)
for (const [a, b] of [
  [
    tex`\setbox1=\hbox{\vrule width 1pt}\saveboxresource1`,
    tex`\setbox1=\hbox{\vrule width 2pt}\saveboxresource1`,
  ],
  [tex`\pdfextension obj {abc}`, tex`\pdfextension obj {xyz}`],
]) {
  assert.notDeepEqual(
    slot(atPage(a), 0x80040008),
    slot(atPage(b), 0x80040008),
    a
  )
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

// N1b: tracked input line numbers, separate page/file reuse, and split PDF
// state. Test every new rule in both directions (must block vs must not).
{
  const runJob = (body, inputs = {}) => {
    const j = job(body, inputs)
    const stacks = []
    for (;;) {
      const r = j.api.step(
        stacks.length === 0 && j.pages.length === 0
          ? [
              "--ini",
              "--interaction=nonstopmode",
              "--halt-on-error",
              "main.tex",
            ]
          : undefined
      )
      assert.ok(!r.status, j.log.join("\n"))
      if (r.reason === "end") return { ...j, stacks, tail: r }
      stacks.push(
        j.api
          .save()
          .streams.filter((s) => s?.file)
          .map((s) => [s.path, s.line, s.file.starts.length - s.line])
      )
    }
  }

  // Encode the small runs in the same representation as the book traces.
  function trace(run) {
    const names = new Map(),
      words = []
    function intern(key) {
      if (!names.has(key)) names.set(key, names.size)
      return names.get(key)
    }
    const pages = run.records.map((r, i) => {
      const { reads, writes, missing, unsupported } = run.pages[i]
      const start = words.length
      for (const row of r.rows)
        words.push(intern(row.key), row.flags, row.lo, row.hi)
      return {
        start,
        end: words.length,
        missing: missing.map(intern),
        boundary: [r.boundary.lo, r.boundary.hi, r.streams],
        inputs: JSON.stringify(run.stacks[i].map(([p, , n]) => [p, n])),
        // The SyncTeX cases inspect the read guard independently of the
        // host's blanket refusal to reuse a sidecar.
        risks: r.risks & ~65536,
        unsupported: unsupported.length,
        auxLines: r.auxLines,
        reads,
        writes: writes.map((w) => [
          w.path,
          w.generation,
          w.truncate ? null : w.at,
          w.bytes && Buffer.from(w.bytes).toString("base64"),
        ]),
      }
    })
    const end = run.tail.tail
    pages.push({
      ...end,
      close: { ...end.close, risks: end.close.risks & ~65536 },
      missing: end.missing.map(intern),
    })
    return { pages, rows: Uint32Array.from(words), names: [...names.keys()] }
  }

  function checkStop(old, next, stopIndex) {
    assert.equal(next.pages.length, old.pages.length)
    const a = trace(old),
      b = trace(next)
    const policy = { terminalClose: true }
    const { blockers, fileInfo } = differences(a, b, policy)
    const blocker = blockers[stopIndex]
    // Negative control for every blocking pair. Remove only the observed
    // guard from the old trace (both absolute and last-number reads for a
    // PDF counter). The same decision must then allow the bad stop.
    if (blocker) {
      if (blocker === "boundary")
        b.pages[stopIndex].boundary = a.pages[stopIndex].boundary
      else if (blocker.startsWith("key ")) {
        const key = Number(blocker.slice(4))
        for (let i = a.pages[stopIndex].end; i < a.rows.length; i += 4) {
          const id = a.names[a.rows[i]]
          if (id === key || (key === 0x80040001 && id === 0x80040008))
            a.rows[i + 1] &= ~1
          if (key === 0x80030001) a.rows[i + 1] &= ~(2 << 16)
        }
      } else if (
        blocker.startsWith("readback ") ||
        blocker.startsWith("auxline-readback ")
      ) {
        for (const page of a.pages.slice(stopIndex + 1, -1)) page.reads = []
      }
      assert.equal(
        differences(a, b, policy).blockers[stopIndex],
        null,
        "control without " + blocker
      )
    }
    if (!blocker && !fileInfo[stopIndex].filesEqual) {
      // Remove the file-only guard and require a false claim of equality.
      // Exercise close dependency propagation separately from page reads.
      if (fileInfo[stopIndex].closeNeedsRepair)
        assert.equal(differences(a, b).blockers[stopIndex], "close")
      for (const page of a.pages.slice(stopIndex + 1)) page.auxLines = []
      a.pages.at(-1).reads = []
      a.pages.at(-1).close = { risks: 0, keys: [] }
      assert.ok(differences(a, b, policy).fileInfo[stopIndex].filesEqual)
    }
    return {
      blocker,
      pagesEqual: blocker === null,
      ...fileInfo[stopIndex],
    }
  }

  // 1a. Line shift unread (non-blocking) vs direct \inputlineno read (blocking).
  {
    const a = runJob(tex`${page}
${page}`)
    const b = runJob(tex`% shifted
${page}
${page}`)
    assert.equal(checkStop(a, b, 0).pagesEqual, true, "unread line shift")
    assert.equal(checkStop(a, b, 0).filesEqual, true, "unread line shift files")

    const c = runJob(tex`${page}
\count0=\inputlineno ${page}`)
    const d = runJob(tex`% shifted
${page}
\count0=\inputlineno ${page}`)
    assert.equal(
      checkStop(c, d, 0).blocker,
      "key " + 0x80030001,
      "direct \\inputlineno must block"
    )
  }

  // 1b. \inputlineno read through a macro: called (blocks), escaping \edef
  // (blocks), unused macro / local group / log (must not block).
  {
    const a = runJob(tex`\def\useLine{\count0=\inputlineno}
${page}
\useLine ${page}`)
    const b = runJob(tex`% shifted
\def\useLine{\count0=\inputlineno}
${page}
\useLine ${page}`)
    assert.equal(
      checkStop(a, b, 0).blocker,
      "key " + 0x80030001,
      "\\inputlineno via macro must block"
    )

    const c = runJob(tex`\def\useLine{\count0=\inputlineno}
${page}
${page}`)
    const d = runJob(tex`% shifted
\def\useLine{\count0=\inputlineno}
${page}
${page}`)
    assert.equal(
      checkStop(c, d, 0).pagesEqual,
      true,
      "unused macro containing \\inputlineno must not block"
    )

    // Escaping \edef captures \inputlineno on page 2 and is read on page 3.
    const e = runJob(tex`${page}
\edef\captured{\the\inputlineno}
${page}
\count0=\captured ${page}`)
    const f = runJob(tex`% shifted
${page}
\edef\captured{\the\inputlineno}
${page}
\count0=\captured ${page}`)
    assert.equal(
      slot(e.records[1], "captured").flags >>> 16,
      2,
      "escaping \\edef emits line-dep bit"
    )
    assert.equal(
      checkStop(e, f, 0).blocker,
      "key " + 0x80030001,
      "escaping \\edef read later must block"
    )

    // Local group \edef + \message must NOT block.
    const g = runJob(tex`${page}
\begingroup\edef\currenvline{\the\inputlineno}\message{\currenvline}\endgroup
${page}`)
    const h = runJob(tex`% shifted
${page}
\begingroup\edef\currenvline{\the\inputlineno}\message{\currenvline}\endgroup
${page}`)
    assert.equal(
      checkStop(g, h, 0).pagesEqual,
      true,
      "local group \\edef and \\message must not block"
    )
  }

  // 1c. \inputlineno in a deferred \write: aux-only blocks filesEqual (not
  // pagesEqual), reading the file back on a later page blocks pagesEqual, and
  // shipping the deferred \write before the stop blocks neither.
  {
    const a = runJob(tex`\immediate\openout1=note.aux
\setbox1=\hbox{\write1{line=\the\inputlineno}}
${page}
\shipout\hbox{\box1\vrule width 10pt height 20pt}
\immediate\closeout1 ${page}`)
    const b = runJob(tex`% shifted
\immediate\openout1=note.aux
\setbox1=\hbox{\write1{line=\the\inputlineno}}
${page}
\shipout\hbox{\box1\vrule width 10pt height 20pt}
\immediate\closeout1 ${page}`)
    const res = checkStop(a, b, 0)
    assert.equal(
      res.pagesEqual,
      true,
      "deferred \\write without readback keeps pages"
    )
    assert.equal(res.filesEqual, false, "deferred \\write marks files unequal")
    assert.ok(res.shiftedAuxPaths.has("/doc/note.aux"))

    // Now page 3 reads note.aux back -> must block pagesEqual at page 1!
    const c = runJob(tex`\immediate\openout1=note.aux
\setbox1=\hbox{\write1{line=\the\inputlineno}}
${page}
\shipout\hbox{\box1\vrule width 10pt height 20pt}
\immediate\closeout1
\openin1=note.aux \read1 to\got \closein1 ${page}`)
    const d = runJob(tex`% shifted
\immediate\openout1=note.aux
\setbox1=\hbox{\write1{line=\the\inputlineno}}
${page}
\shipout\hbox{\box1\vrule width 10pt height 20pt}
\immediate\closeout1
\openin1=note.aux \read1 to\got \closein1 ${page}`)
    assert.equal(
      checkStop(c, d, 0).blocker,
      "auxline-readback /doc/note.aux",
      "deferred \\write read back later must block pages"
    )

    // Deferred \write shipped on page 1 (before stop) -> page 1 keeps pages & files.
    const e = runJob(tex`\immediate\openout1=note.aux
\shipout\hbox{\write1{line=\the\inputlineno}\vrule width 10pt height 20pt}
\immediate\closeout1 ${page}`)
    const f = runJob(tex`% shifted
\immediate\openout1=note.aux
\shipout\hbox{\write1{line=\the\inputlineno}\vrule width 10pt height 20pt}
\immediate\closeout1 ${page}`)
    const resDone = checkStop(e, f, 0)
    assert.equal(
      resDone.pagesEqual,
      true,
      "completed deferred \\write keeps pages"
    )
    assert.equal(
      resDone.filesEqual,
      true,
      "completed deferred \\write keeps files"
    )
  }

  // 1d. \inputlineno in Lua (tex.inputlineno, status.linenumber, modeline)
  // vs Lua that does not read line numbers.
  for (const [expr, expectedKey] of [
    ["local n = tex.inputlineno", 0x80030001],
    ["local n = status.linenumber", 0x80030001],
  ]) {
    const a = runJob(tex`${page}
\directlua{${expr}} ${page}`)
    const b = runJob(tex`% shifted
${page}
\directlua{${expr}} ${page}`)
    assert.equal(
      checkStop(a, b, 0).blocker,
      "key " + expectedKey,
      "Lua read " + expr + " must block"
    )
  }
  {
    // Open nest inside child.tex (whose line shifts, then closes before page 2):
    // main.tex's line is unchanged, so only 0x8003ffff catches the saved modeline.
    const a = runJob(
      tex`\input child.tex
\directlua{local n = tex.nest[tex.nest.ptr].modeline} ${page}}`,
      { "child.tex": tex`\setbox0=\vbox{${page}` }
    )
    const b = runJob(
      tex`\input child.tex
\directlua{local n = tex.nest[tex.nest.ptr].modeline} ${page}}`,
      {
        "child.tex": tex`% shifted
\setbox0=\vbox{${page}`,
      }
    )
    assert.equal(
      checkStop(a, b, 0).blocker,
      "key " + 0x8003ffff,
      "Lua read of open nest modeline must block via saved_line"
    )

    const c = runJob(tex`${page}
\hbox{\directlua{local n = tex.nest[tex.nest.ptr].modeline}} ${page}`)
    const d = runJob(tex`% shifted
${page}
\hbox{\directlua{local n = tex.nest[tex.nest.ptr].modeline}} ${page}`)
    assert.equal(
      checkStop(c, d, 0).blocker,
      "key " + 0x80030001,
      "Lua read of same-page nest modeline must block"
    )
  }
  {
    const a = runJob(tex`${page}
\directlua{local x = 1 + 1} ${page}`)
    const b = runJob(tex`% shifted
${page}
\directlua{local x = 1 + 1} ${page}`)
    assert.equal(
      checkStop(a, b, 0).pagesEqual,
      true,
      "Lua without line read must not block"
    )
  }

  // 1e. \inputlineno after a child file closed: shift inside closed child does
  // not block parent read; shift in suspended parent DOES block after child closes.
  {
    const a = runJob(
      tex`\input child.tex
\count0=\inputlineno ${page}`,
      { "child.tex": tex`${page}` }
    )
    const b = runJob(
      tex`\input child.tex
\count0=\inputlineno ${page}`,
      {
        "child.tex": tex`% shifted child
${page}`,
      }
    )
    assert.equal(
      checkStop(a, b, 0).pagesEqual,
      true,
      "shifted child closed before parent \\inputlineno must not block"
    )

    const c = runJob(
      tex`\input child.tex
\count0=\inputlineno ${page}`,
      { "child.tex": tex`${page}` }
    )
    const d = runJob(
      tex`% shifted parent
\input child.tex
\count0=\inputlineno ${page}`,
      { "child.tex": tex`${page}` }
    )
    assert.equal(
      checkStop(c, d, 0).blocker,
      "key " + 0x80030001,
      "shifted suspended parent read after child closes must block"
    )
  }

  // 1f. Saved lines & synctex: \synctex=1 blocks; \synctex=0 with open group does not.
  {
    const a = runJob(tex`\synctex=1 ${page}
${page}`)
    const b = runJob(tex`% shifted
\synctex=1 ${page}
${page}`)
    assert.ok(a.records[0].risks & 65536)
    assert.equal(
      checkStop(a, b, 0).blocker,
      "key " + 0x80030001,
      "synctex=1 must block on shifted line"
    )

    const c = runJob(tex`\begingroup ${page}
\endgroup ${page}`)
    const d = runJob(tex`% shifted
\begingroup ${page}
\endgroup ${page}`)
    assert.equal(
      checkStop(c, d, 0).pagesEqual,
      true,
      "open group saved_line without synctex must not block"
    )
  }

  // 2. Separate page vs file reuse: changed prefix aux read back on page 2
  // blocks pages; read only at close marks closeNeedsRepair without blocking pages.
  {
    const a =
      runJob(tex`\immediate\openout1=data.aux \immediate\write1{A}\immediate\closeout1 ${page}
\openin1=data.aux \read1 to\v \closein1 ${page}`)
    const b =
      runJob(tex`\immediate\openout1=data.aux \immediate\write1{B}\immediate\closeout1 ${page}
\openin1=data.aux \read1 to\v \closein1 ${page}`)
    assert.equal(
      checkStop(a, b, 0).blocker,
      "readback /doc/data.aux",
      "aux readback on later page must block"
    )

    const c =
      runJob(tex`\immediate\openout1=data.aux \immediate\write1{A}\immediate\closeout1 ${page}
${page}
\openin1=data.aux \read1 to\v \closein1`)
    const d =
      runJob(tex`\immediate\openout1=data.aux \immediate\write1{B}\immediate\closeout1 ${page}
${page}
\openin1=data.aux \read1 to\v \closein1`)
    const res = checkStop(c, d, 0)
    assert.equal(res.pagesEqual, true, "close-only readback keeps pages")
    assert.equal(
      res.closeNeedsRepair,
      true,
      "close-only readback marks close repair"
    )
    assert.equal(
      res.filesEqual,
      false,
      "close-only readback marks files unequal"
    )
  }

  // 3a. Destination that disappears (blocks boundary) vs shifted dest objnum
  // or different creation order (must not block boundary).
  {
    const a = runJob(
      tex`\shipout\hbox{\pdfextension startlink goto name {vanish}\vrule width 5pt height 5pt\pdfextension endlink\pdfextension dest name {vanish} xyz}
${page}`
    )
    const b = runJob(
      tex`\shipout\hbox{\pdfextension startlink goto name {vanish}\vrule width 5pt height 5pt\pdfextension endlink}
${page}`
    )
    assert.equal(
      checkStop(a, b, 0).blocker,
      "boundary",
      "disappearing destination must block"
    )

    const c = runJob(
      tex`\shipout\hbox{\pdfextension dest name {alpha} xyz\pdfextension dest name {beta} xyz\vrule width 5pt height 5pt}
${page}`
    )
    const d = runJob(
      tex`\pdfextension obj {extra}
\shipout\hbox{\pdfextension dest name {beta} xyz\pdfextension dest name {alpha} xyz\vrule width 5pt height 5pt}
${page}`
    )
    assert.equal(
      checkStop(c, d, 0).pagesEqual,
      true,
      "reordered destinations and shifted objnum must not block"
    )
  }

  // 3b. Link in pending text (blocks boundary) vs already-shipped link
  // (must not block boundary).
  {
    const a = runJob(
      tex`\vbox{\hbox{\pdfextension startlink goto name {one}\vrule width 5pt height 5pt\pdfextension endlink}}${page}
${page}`
    )
    const b = runJob(
      tex`\vbox{\hbox{\pdfextension startlink goto name {two}\vrule width 5pt height 5pt\pdfextension endlink}}${page}
${page}`
    )
    assert.equal(
      checkStop(a, b, 0).blocker,
      "boundary",
      "link in pending vertical list must block"
    )

    const c = runJob(
      tex`\shipout\hbox{\pdfextension startlink user {/Subtype/Link/A<</S/URI/URI(https://a.example)>>}\vrule width 5pt height 5pt\pdfextension endlink}
${page}`
    )
    const d = runJob(
      tex`\shipout\hbox{\pdfextension startlink user {/Subtype/Link/A<</S/URI/URI(https://b.example)>>}\vrule width 5pt height 5pt\pdfextension endlink}
${page}`
    )
    assert.equal(
      checkStop(c, d, 0).pagesEqual,
      true,
      "already-shipped link must not block"
    )
  }

  // 3c. \pdflastobj read later (blocks), same-page \pdflastobj after shift
  // (blocks via 0x80040008), \pdfextension refobj pre-page (blocks), vs
  // unread shifted objects and fresh opaque resource wrapper (must not block),
  // vs inspecting opaque resource wrapper with \meaning (blocks).
  {
    const a = runJob(tex`\pdfextension obj {x} ${page}
\count0=\pdffeedback lastobj ${page}`)
    const b = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
\count0=\pdffeedback lastobj ${page}`)
    assert.equal(
      checkStop(a, b, 0).blocker,
      "key " + 0x80040001,
      "incoming \\pdflastobj read must block"
    )

    const c = runJob(tex`\pdfextension obj {x} ${page}
\pdfextension obj {z}\count0=\pdffeedback lastobj ${page}`)
    const d = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
\pdfextension obj {z}\count0=\pdffeedback lastobj ${page}`)
    assert.equal(
      checkStop(c, d, 0).blocker,
      "key " + 0x80040008,
      "absolute objnum read after shift must block"
    )

    const e = runJob(tex`\pdfextension obj {alpha} ${page}
\shipout\hbox{\pdfextension refobj 1\vrule width 5pt height 5pt}`)
    const f = runJob(tex`\pdfextension obj {beta} ${page}
\shipout\hbox{\pdfextension refobj 1\vrule width 5pt height 5pt}`)
    assert.equal(
      checkStop(e, f, 0).blocker,
      "key " + 0x80040008,
      "refobj of pre-page object must block"
    )

    const g = runJob(tex`\pdfextension obj {x} ${page}
${page}`)
    const h = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
${page}`)
    assert.equal(
      checkStop(g, h, 0).pagesEqual,
      true,
      "unread shifted pdf objects must not block"
    )

    const i = runJob(tex`\pdfextension obj {x} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \xdef\res{\useboxresource\the\lastsavedboxresourceindex}\shipout\hbox{\res}`)
    const k = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \xdef\res{\useboxresource\the\lastsavedboxresourceindex}\shipout\hbox{\res}`)
    assert.equal(
      checkStop(i, k, 0).pagesEqual,
      true,
      "fresh opaque resource wrapper must not block"
    )

    const p = runJob(tex`\pdfextension obj {x} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \xdef\res{\useboxresource\the\lastsavedboxresourceindex}\edef\peek{\meaning\res}\shipout\hbox{\res}`)
    const q = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \xdef\res{\useboxresource\the\lastsavedboxresourceindex}\edef\peek{\meaning\res}\shipout\hbox{\res}`)
    assert.equal(
      checkStop(p, q, 0).blocker,
      "key " + 0x80040008,
      "inspecting opaque resource wrapper via \\meaning must block"
    )

    // Neither a name lookup nor a comparison against a primitive
    // inspects the digits. Comparing two macro bodies does.
    const probe = (extra, test) =>
      runJob(tex`\pdfextension obj {x}${extra} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0
\xdef\res{\useboxresource\the\lastsavedboxresourceindex}
${test}\shipout\hbox{\res}`)
    for (const [test, expected] of [
      [tex`\ifcsname res\endcsname\fi\ifx\res\relax\fi`, null],
      [tex`\def\other{\useboxresource4}\ifx\res\other\fi`, "key " + 0x80040008],
    ])
      assert.equal(
        checkStop(probe("", test), probe(tex`\pdfextension obj {y}`, test), 0)
          .blocker,
        expected
      )

    // Using \pdffeedback lastobj inside width of \useboxresource must still block.
    const r = runJob(tex`\pdfextension obj {x} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \shipout\hbox{\useboxresource width \pdffeedback lastobj pt \lastsavedboxresourceindex}`)
    const s = runJob(tex`\pdfextension obj {x}\pdfextension obj {y} ${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0 \shipout\hbox{\useboxresource width \pdffeedback lastobj pt \lastsavedboxresourceindex}`)
    assert.equal(
      checkStop(r, s, 0).blocker,
      "key " + 0x80040001,
      "\\pdflastobj inside \\useboxresource width must block"
    )
  }

  // A shifted allocation changes the image behind handle 2. The live
  // dictionary order and both files are identical across the two runs.
  {
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOoBgAAfQB8EB20bAAAAABJRU5ErkJggg==",
      "base64"
    )
    const cached = (extra, use) =>
      runJob(
        tex`${extra}\saveimageresource{a.png}\saveimageresource{b.png}${page}
\shipout\hbox{${use}\vrule width 1pt}`,
        { "a.png": pixel, "b.png": pixel }
      )
    for (const [use, expected] of [
      ["", null],
      [tex`\useimageresource 2 `, "key " + 0x90000002],
    ])
      assert.equal(
        checkStop(cached("", use), cached(tex`\pdfextension obj {x}`, use), 0)
          .blocker,
        expected
      )
  }
  {
    const last = (extra, lua) =>
      runJob(tex`\pdfextension obj {x}${extra}${page}
\directlua{local n = ${lua}} ${page}`)
    for (const [expr, expected] of [
      ["0", null],
      ["pdf.getlastobj()", "key " + 0x80040001],
    ])
      assert.equal(
        checkStop(last("", expr), last(tex`\pdfextension obj {y}`, expr), 0)
          .blocker,
        expected
      )
  }

  // A key first installed on either side must survive rewinding a later
  // installation, even when its digest is zero.
  {
    const two = () =>
      runJob(tex`${page}
${page}`)
    const present = two(),
      absent = two()
    const key = 0xc000ffff
    const row = { key, flags: 15, lo: 0, hi: 0 }
    present.records[0].rows.push(row)
    for (const run of [present, absent])
      run.records[1].rows.push({ ...row, lo: 1 })
    for (const [a, b] of [
      [present, absent],
      [absent, present],
    ]) {
      assert.deepEqual(differences(trace(a), trace(b)).blockers, [
        "key " + key,
        null,
      ])
    }
    absent.records[0].rows.push(row)
    assert.deepEqual(differences(trace(present), trace(absent)).blockers, [
      null,
      null,
    ])
  }

  // Page dictionaries live in TeX registers and in a separate Lua table.
  // A document field matters for a preview only if a consumer reads it.
  {
    function expectGuard(name, actual, expected) {
      assert.equal(actual, expected, name)
    }
    for (const setting of [
      tex`\pdfvariable pagesattr {/Rotate VALUE}`,
      ...[
        "pageattributes",
        "pagesattributes",
        "pageresources",
        "xformattributes",
        "xformresources",
      ].map((field) => tex`\directlua{pdf.set${field}("/Test VALUE")}`),
    ]) {
      const attr = (value) =>
        runJob(tex`${setting.replace("VALUE", value)} ${page}
${page}`)
      const a = attr(0)
      expectGuard(setting, checkStop(a, attr(90), 0).blocker, "boundary")
      assert.equal(checkStop(a, attr(0), 0).blocker, null)
    }
    const metadata = (title, later) =>
      runJob(tex`\directlua{pdf.setinfo("/Title (${title})")} ${page}
${later} ${page}`)
    const a = metadata("abc", ""),
      b = metadata("xyz", "")
    assert.equal(checkStop(a, b, 0).blocker, null)
    expectGuard(
      "final PDF metadata",
      JSON.stringify(a.records[0].pdfFinal) ===
        JSON.stringify(b.records[0].pdfFinal),
      false
    )
    const inspect = tex`\directlua{tex.count[0]=string.byte(pdf.getinfo(),9)}`
    expectGuard(
      "metadata readback",
      checkStop(metadata("abc", inspect), metadata("xyz", inspect), 0).blocker,
      "key " + 0x80040009
    )

    // Only a direct use consumes an opaque index. A macro can steal the
    // digits during a dimension scan, or expand after a leading sign.
    const resource = (extra, use) =>
      runJob(tex`\catcode35=6 \pdfextension obj {x}${extra}${page}
\setbox0=\hbox{\vrule width 5pt}\saveboxresource 0
\xdef\res{\useboxresource\the\lastsavedboxresourceindex}
\def\check#1{\ifodd#1 \else\fi\lastsavedboxresourceindex}
\def\grab#1#2{#2pt}\def\digits{\the\lastsavedboxresourceindex}
\shipout\hbox{\useboxresource ${use}}`)
    for (const [use, observed] of [
      [tex`width 5pt \lastsavedboxresourceindex`, false],
      [tex`width \expandafter\grab\res \lastsavedboxresourceindex`, true],
      [tex`+\digits `, true],
      [tex`+\expandafter\check\the\lastsavedboxresourceindex`, true],
      [
        tex`+\ifodd\lastsavedboxresourceindex\else\fi\lastsavedboxresourceindex`,
        true,
      ],
    ]) {
      const r = checkStop(
        resource("", use),
        resource(tex`\pdfextension obj {y}`, use),
        0
      )
      expectGuard(use, r.blocker, observed ? "key " + 0x80040008 : null)
    }

    const count = (extra, read) =>
      runJob(tex`\pdfextension obj {x}${extra}${page}
${read}
\shipout\hbox{\vrule width \count0 pt}`)
    for (const read of [
      "",
      tex`\directlua{local w,d=pdf.getnofobjects() tex.count[0]=w+d}`,
    ]) {
      const a = count("", read),
        b = count(tex`\pdfextension obj {y}`, read)
      expectGuard(
        "written and dropped objects",
        checkStop(a, b, 0).blocker,
        read ? "key " + 0x80040008 : null
      )
    }

    // These expansions mutate TeX state even when their text goes only
    // to the terminal or to an auxiliary file that nobody reads.
    for (const [sink, body, expected] of [
      ["message", tex`\message{\the\inputlineno}`, null],
      [
        "Lua in message",
        tex`\message{\directlua{tex.count[0]=\the\inputlineno}}`,
        1,
      ],
      [
        "Lua in log",
        tex`\immediate\write-1{\directlua{tex.count[0]=\the\inputlineno}}`,
        1,
      ],
      [
        "macro in Lua",
        tex`\edef\loc{\the\inputlineno}\message{\directlua{tex.count[0]=\loc}}`,
        1,
      ],
      [
        "Lua in deferred write",
        tex`\immediate\openout1=note.aux \shipout\hbox{\write1{\directlua{tex.count[0]=\the\inputlineno}}}`,
        1,
      ],
      [
        "line decides whether Lua runs",
        tex`\immediate\openout1=note.aux \shipout\hbox{\write1{\ifodd\inputlineno \directlua{tex.count[0]=12}\fi}}`,
        1,
      ],
      [
        "assignment",
        tex`\message{\immediateassignment\count0=\inputlineno}`,
        1,
      ],
      [
        "assignments",
        tex`\message{\immediateassigned{\count0=\inputlineno}}`,
        1,
      ],
    ]) {
      const text = tex`${page}
${body}
${page}`
      expectGuard(
        sink,
        checkStop(runJob(text), runJob("% shift\n" + text), 0).blocker,
        expected ? "key " + 0x80030001 : null
      )
    }
  }

  // `bookmark` writes a source line only if its macro is not empty. A body
  // with a literal line number never is, so that test reads no line. Digits
  // that a macro could take away again, and every other test, still do.
  {
    const lua = tex`\directlua{tex.count[0]=12}`
    const line = tex`\edef\loc{\the\inputlineno}`
    const key = "key " + 0x80030001
    const other = tex`\edef\other{\the\inputlineno}`
    const both = tex`\ifx\loc\other ${lua}\fi`
    for (const [define, body, blocker, written] of [
      [line, tex`\ifx\loc\empty\else srcline=\loc\fi`, null, true],
      [line, tex`\ifx\empty\loc\else srcline=\loc\fi`, null, true],
      [line, tex`\ifx\loc\empty ${lua}\else x\fi`, null, false],
      [
        line,
        tex`\expandafter\ifx\csname loc\endcsname\empty\else\loc\fi`,
        null,
        true,
      ],
      [
        tex`\edef\loc{ on line \the\inputlineno}`,
        tex`\ifx\loc\empty ${lua}\fi`,
        null,
        false,
      ],
      [
        tex`${line}\begingroup\def\loc{}\endgroup`,
        tex`\ifx\loc\empty ${lua}\fi`,
        null,
        false,
      ],
      // Another operand, or another test.
      [tex`${line}\def\other{12}`, both, key],
      [tex`${line}${other}`, both, key],
      [tex`${line}\let\other\relax`, both, key],
      [line, tex`\if1\loc ${lua}\fi`, key],
      [line, tex`\ifnum\loc=12 ${lua}\fi`, key],
      [line, tex`\ifodd\inputlineno ${lua}\fi`, key],
      // The other operand is empty for some lines only.
      [tex`${line}\edef\other{\expandafter\gobble\loc}`, both, key],
      // The body can be empty for some lines.
      ...[
        tex`\ifodd\inputlineno a\fi`,
        tex`\ifodd\inputlineno \the\inputlineno\fi`,
        tex`\expandafter\gobble\the\inputlineno`,
        tex`\expandafter\gobble\expanded{\the\inputlineno}`,
        tex`\expandafter\until\the\inputlineno\end\the\inputlineno\end`,
        tex`\the\toks\inputlineno`,
        tex`\the\expandafter\pick\the\inputlineno`,
        tex`\ifcase\inputlineno\else\fi`,
      ].map((text) => [
        tex`\edef\loc{${text}}`,
        tex`\ifx\loc\empty ${lua}\fi`,
        key,
      ]),
      ...[
        tex`\xdef\loc{\first}`,
        tex`\xdef\loc{\expandafter\gobble\first}`,
        tex`\edef\loc{\expandafter\cut\meaning\first}`,
        tex`\edef\loc{\expandafter\gobble\detokenize\expandafter{\first}}`,
        tex`\directlua{token.set_macro("loc",string.sub(token.get_macro("first"),2))}`,
      ].map((define) => [
        tex`\edef\first{\the\inputlineno}${define}`,
        tex`\ifx\loc\empty ${lua}\fi`,
        key,
      ]),
      [
        tex`\directlua{token.set_macro("loc",string.rep("a",math.fmod(tex.inputlineno,2)))}`,
        tex`\ifx\loc\empty ${lua}\fi`,
        key,
      ],
    ]) {
      const text = tex`\catcode35=6 \immediate\openout1=note.aux ${page}
\def\empty{}\def\gobble#1{}\def\until#1\end{}\def\cut#1->#2{}\def\pick#1{\toks#1}
${define}\immediate\write1{${body}}
${page}`
      const name = define + " " + body
      const a = runJob(text),
        result = checkStop(a, runJob("% shift\n" + text), 0)
      assert.equal(result.blocker, blocker, name)
      if (blocker) continue
      assert.deepEqual(
        a.records[1].auxLines.map((x) => x.path),
        written ? ["/doc/note.aux"] : [],
        name
      )
      assert.equal(result.filesEqual, !written, name)
    }
  }

  // A line number stays confined to the text of a write, a message or an
  // \edef only while nothing else can take its digits. \check runs Lua on
  // odd lines, so one of the two runs skips it without a trace.
  {
    const lua = tex`\directlua{tex.count[0]=12}`
    const line = tex`\edef\loc{\the\inputlineno}`
    const write = (text) => tex`\immediate\write1{${text}}`
    const message = (text) => tex`\message{${text}}`
    const edef = (text) => tex`\edef\unused{${text}}`
    const branches = [
      ["", tex`\expandafter\ifodd\the\inputlineno\space ${lua}\fi`],
      [line, tex`\expandafter\ifodd\loc\space ${lua}\fi`],
      ["", tex`\expandafter\check\the\inputlineno.`],
      ["", tex`\expandafter\expandafter\expandafter\check\the\inputlineno.`],
      [line, tex`\expandafter\check\loc.`],
      [tex`\edef\loc{\noexpand\check\the\inputlineno.}`, tex`\loc`],
      ["", tex`\expanded{\noexpand\check\the\inputlineno.}`],
      [line, tex`\expanded{\noexpand\check\loc.}`],
      ["", tex`\expandafter\check\number\inputlineno.`],
      [
        "",
        tex`\expandafter\check\number\expandafter\cut\romannumeral\inputlineno.`,
      ],
      [line, tex`\expandafter\check\detokenize\expandafter{\loc}.`],
      [line, tex`\expandafter\check\unexpanded\expandafter{\loc}.`],
      [line, tex`\csname x\expandafter\check\loc.\endcsname`],
      [line, tex`\check\loc.`],
      [line, tex`\pass{\loc}`],
      [line, tex`\if\number\loc\space\else${lua}\fi`],
    ]
    const observed = []
    for (const sink of [write, message, edef]) {
      for (const [define, text] of branches)
        observed.push([define, sink(text), "key"])
      // Safe, but not told apart from the ones above.
      for (const text of [
        tex`\number\inputlineno`,
        tex`\romannumeral\inputlineno`,
        tex`\expanded{\the\inputlineno}`,
        tex`\detokenize\expandafter{\loc}`,
        tex`\unexpanded\expandafter{\loc}`,
      ])
        observed.push([line, sink(text), "key"])
      for (const [define, text] of [
        ["", tex`\the\inputlineno`],
        ["", tex`\online`],
        [line, tex`\loc`],
        [line, tex`\copy{\loc}`],
        [line, tex`\csname loc\endcsname`],
        [tex`\edef\loc{\online}`, tex`\loc`],
        [line, tex`\ifx\loc\empty\else,srcline={\csname loc\endcsname}\fi`],
      ])
        observed.push([define, sink(text), sink === write ? "file" : null])
      // Neither reads the number, nor does copying the name.
      for (const text of [
        tex`\detokenize{\the\inputlineno}`,
        tex`\unexpanded{\the\inputlineno}`,
        tex`\unexpanded{\loc}`,
      ])
        observed.push([line, sink(text), null])
    }
    for (const [define, body, expected] of observed) {
      const text = tex`\catcode35=6 \immediate\openout1=note.aux ${page}
\def\empty{}\def\space{ }\def\online{ on input line \the\inputlineno}
\def\check#1.{\ifodd#1 ${lua}\fi}\def\pass#1{\expandafter\check#1.}\def\copy#1{#1}
\def\cut#1{\ifx#1x1\else2\fi}
${define}${body}
${page}`
      const name = define + " " + body
      const a = runJob(text)
      const result = checkStop(a, runJob("% shift\n" + text), 0)
      const key = expected === "key" ? "key " + 0x80030001 : null
      assert.equal(result.blocker, key, name)
      if (!key) assert.equal(result.filesEqual, expected !== "file", name)
    }
  }

  // A saved local definition can cross a page boundary, then be
  // restored and read, or discarded without ever being inspected.
  for (const use of ["", tex`\count0=\outerline`]) {
    const body = tex`${page}
\begingroup\edef\outerline{\the\inputlineno}
\begingroup\def\outerline{0}${page}
\endgroup ${use} \endgroup ${page}`
    const a = runJob(body),
      b = runJob("% shift\n" + body)
    assert.equal(checkStop(a, b, 0).pagesEqual, !use, "saved definition " + use)
  }
  for (const [begin, show, end] of [
    [tex`\begingroup`, tex`\showgroups`, tex`\endgroup`],
    [tex`\iftrue`, tex`\showifs`, tex`\fi`],
  ]) {
    const parent = tex`\immediate\openout1=note.aux \showstream=1 \input child.tex
${show} ${end} ${page}`
    const pair = (shift) =>
      runJob(parent, { "child.tex": shift + begin + " " + page })
    const a = pair(""),
      b = pair("% shift\n")
    assert.equal(checkStop(a, b, 0).blocker, "key " + 0x8003ffff, show)
    assert.notDeepEqual(a.FS.readFile("note.aux"), b.FS.readFile("note.aux"))
  }
  {
    // An immediate write can close the descriptor and reuse it before
    // shipout. The path must still be the first file's.
    const body = tex`${page}
\immediate\openout1=first.aux \immediate\write1{\the\inputlineno}
\immediate\closeout1 \immediate\openout1=second.aux ${page}`
    const a = runJob(body),
      b = runJob("% shift\n" + body)
    assert.deepEqual(
      a.records[1].auxLines.map((x) => x.path),
      ["/doc/first.aux"]
    )
    assert.equal(checkStop(a, b, 0).filesEqual, false)
    const tail = tex`\immediate\openout1=end.aux ${page}
${page}
\immediate\write1{\the\inputlineno}`
    const x = runJob(tail),
      y = runJob("% shift\n" + tail)
    assert.equal(checkStop(x, y, 0).filesEqual, false)
    assert.equal(checkStop(x, y, 0).pagesEqual, true)
  }
  {
    const old = Buffer.from(
      tex`\BKM@entry{id=1,dest={AB},srcline={10},srcfile={2E2F612E746578}}{FE}` +
        "\n"
    )
    const shifted = shiftBookmarks(old, "a.tex", 3)
    assert.equal(shifted.toString(), old.toString().replace("{10}", "{13}"))
    assert.deepEqual(shiftBookmarks(old, "b.tex", 3), old)
    assert.notEqual(
      shifted.toString(),
      old.toString().replace("{10}", "{13}").replace("{FE}", "{AB}")
    )
    const aux = (n, title) =>
      new Map([
        [
          "/doc/a.aux",
          Buffer.from(
            tex`\@writefile{toc}{\contentsline {chapter}{${title}}{${n}}{c.1}\protected@file@percent }` +
              "\n"
          ),
        ],
        [
          "/doc/a.toc",
          Buffer.from(tex`\contentsline {chapter}{Intro}{9}{c.1}%` + "\n"),
        ],
      ])
    assert.equal(
      repairList(aux(9, "Intro"), aux(10, "Intro"), "/doc/a.toc").toString(),
      tex`\contentsline {chapter}{Intro}{10}{c.1}%` + "\n"
    )
    assert.throws(() =>
      repairList(aux(9, "Intro"), aux(10, "Changed"), "/doc/a.toc")
    )
  }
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
console.log("Checkpoint smoke tests passed")

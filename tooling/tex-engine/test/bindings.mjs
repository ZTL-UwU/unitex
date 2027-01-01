// Compare TeX with an independent stack of bindings. Pass 2048 as the
// second argument to exercise all combinations, including a resume in each.
import assert from "node:assert/strict"
import { insert, marks } from "../protocol.mjs"
import { job, page, pause } from "./job.mjs"
import { differences } from "./reuse.mjs"
import { runJob, trace } from "./trace.mjs"

const tex = String.raw
const name = "probe"
const reads = [
  tex`\ifdefined\probe\fi`,
  tex`\ifx\probe\relax\fi`,
  tex`\edef\other{\meaning\probe}`,
  tex`\let\other\probe`,
  tex`\directlua{token.get_macro("probe")}`,
  tex`\directlua{token.get_next()}\probe`,
  tex`\ifcsname probe\endcsname\fi`,
  tex`\toks1={\probe}`,
]
const begin = tex`\begingroup`
const end = tex`\endgroup`
const flags = (record, key = name) =>
  (record.rows.find((r) => r.key === key)?.flags ?? 0) & 3

function program(mask) {
  const groups = []
  let value,
    entry,
    used,
    body = "",
    serial = 0
  const pages = []
  function open() {
    groups.push({ outer: value })
    body += begin
  }
  function close() {
    const group = groups.pop()
    if (!group.cancelled) value = group.outer
    body += end
  }
  function assign(global = false) {
    if (global) {
      for (const group of groups) group.cancelled = true
    } else {
      const group = groups.at(-1)
      if (group.cancelled) {
        group.outer = value
        group.cancelled = false
      }
      // A first write at the same level as a definition from a previous
      // page is conservative. There is no new save in this case.
      if (entry === value && value.level === groups.length) used = true
      if (entry === value) group.saved = true
    }
    body += (global ? "\\gdef" : "\\def") + `\\probe{${++serial}}`
    value = { level: global ? 0 : groups.length }
  }
  function inspect() {
    body += reads[(mask + serial) % reads.length]
    if (value === entry) used = true
  }
  function ship() {
    // An incoming value still on the save stack can escape this page,
    // even if a global assignment will eventually discard it.
    for (const group of groups) {
      if (group.saved) used = true
      group.saved = false
    }
    pages.push((used ? 1 : 0) | (value === entry ? 0 : 2))
    body += page + "\n"
    entry = value
    used = false
  }

  body += mask & 1 ? tex`\gdef\probe{A}` : tex`\global\let\probe\missing`
  value = { level: 0 }
  ship()
  if (mask & 2) inspect()
  open()
  assign()
  if (mask & 4) assign()
  if (mask & 8) ship()
  open()
  assign(!!(mask & 16))
  if (mask & 32) assign()
  body += pause
  if (mask & 64) ship()
  if (mask & 128) inspect()
  if (mask & 256) assign(true)
  close()
  if (mask & 512) ship()
  if (mask & 1024) inspect()
  close()
  ship()
  ship()
  inspect()
  ship()
  return { body, pages }
}

// Disturb both the active definition and its saves, without shipping or
// doing file I/O. Roll back only marked blocks before resuming the program.
function branch(j, shadow) {
  const { api, m } = j
  const state = api.save()
  function copy(from, to) {
    const dirty = marks(m)
    for (let i = 0; i < dirty.length; i++) {
      if (!dirty[i]) continue
      const at = i * 256
      to.set(from.subarray(at, at + 256), at)
    }
    dirty.fill(0)
  }
  copy(m.HEAPU8, shadow)
  insert(m, end + end + tex`\gdef\probe{branch}` + pause)
  j.step("explicit")
  copy(shadow, m.HEAPU8)
  api.restore(state)
}

const count = Number(process.argv[3] ?? 24)
for (let start = 0; start < count; start += 256) {
  const cases = Array.from({ length: Math.min(256, count - start) }, (_, i) =>
    program(((start + i) * 1327) % 2048)
  )
  const j = job(cases.map((p) => p.body).join("\n"))
  const shadow = j.m.HEAPU8.slice()
  for (const { body, pages } of cases) {
    const first = j.records.length
    for (const line of body.trim().split("\n")) {
      if (line.includes(pause)) {
        j.step("explicit")
        branch(j, shadow)
      }
      j.step("page")
    }
    assert.deepEqual(
      j.records.slice(first).map((r) => flags(r)),
      pages,
      body
    )
  }
  j.step("end")
}
console.log(count, "binding programs with resume OK")

function check(before, action, expected, inputs) {
  const j = runJob(before + page + "\n" + action + page, inputs)
  assert.equal(flags(j.records[1]), expected, action)
}

const initial = tex`\def\probe{old}`
for (const lhs of [
  tex`\def\probe{new}`,
  tex`\long\protected\gdef\probe{new}`,
  tex`\let\probe=\relax`,
  tex`\futurelet\probe\relax\relax`,
  tex`\chardef\probe=42 `,
  tex`\countdef\probe=60000 `,
  tex`\directlua{token.set_macro("probe","new")}`,
  tex`\globaldefs=1 {\def\probe{new}}`,
])
  check(initial, lhs, 2)
check(initial, tex`\openin1=data.txt \read1 to\probe\closein1`, 2, {
  "data.txt": "new",
})
check(
  initial,
  tex`{\let\probe\relax\probe}{\def\probe{B}\ifdefined\probe\fi}`,
  0
)
check(initial, tex`{\def\probe{temp}\aftergroup\probe}`, 1)
check(initial, tex`\let\probe\probe`, 3)
check(initial, tex`\edef\probe{\probe x}`, 3)
check(initial, tex`\ifdefined\probe\fi\def\probe{B}`, 3)
check(initial, tex`\ifx\probe\relax\fi\def\probe{B}`, 3)
check(initial, tex`\edef\copyname{\meaning\probe}`, 1)
check(
  initial,
  tex`\expandafter\let\expandafter\other\csname probe\endcsname`,
  1
)
check(initial, tex`\let\other\probe`, 1)
check(initial, tex`\futurelet\other\relax\probe`, 1)
check(initial, tex`\directlua{assert(token.get_macro("probe")=="old")}`, 1)
check(initial, tex`\directlua{token.get_next()}\probe`, 1)
check(initial, tex`\directlua{token.scan_token()}\probe`, 1)
check(initial, tex`\edef\other{\noexpand\probe}`, 1)
check(initial, tex`\def\other{\probe}`, 1)
check(initial, tex`\toks2={\probe}`, 1)
check(initial, tex`\iffalse\probe\fi`, 1)
check(tex`\let\probe\else`, tex`\iffalse\probe\fi`, 1)
check(tex`\let\probe\fi`, tex`\iffalse\probe`, 1)
check(tex`\let\probe\or`, tex`\ifcase1 \probe\fi`, 1)
check(tex`\let\probe\iftrue`, tex`\iffalse\probe\fi\fi`, 1)
// A control sequence used as a delimiter is examined inside get_next.
// In an ordinary assignment its previous meaning is immaterial.
for (const alias of [
  tex`\let\probe={`,
  tex`\let\probe=}`,
  tex`\catcode35=6 \let\probe=#`,
  tex`\catcode38=4 \let\probe=&`,
  tex`\let\probe=\span`,
  tex`\let\probe=\cr`,
  tex`\catcode126=13 \def~{}\let\probe=~`,
  tex`\def\spacechar{ }\def\spacelet{\let\probe= }\expandafter\spacelet\spacechar`,
]) {
  check(alias, tex`\def\probe{new}`, 2)
  check(alias, tex`\ifx\probe\relax\fi`, 1)
}
check(initial, tex`\catcode35=6 \halign{#\cr\def\probe{B}\cr}`, 1)
check(tex`\outer\def\probe{}`, tex`\def\probe{new}`, 2)
check(tex`\let\probe=\cr`, tex`\catcode35=6 \halign{#\cr X\probe}`, 1)
check(
  initial,
  tex`\directlua{tex.definefont("probe",font.define({name="test",characters={}}))}`,
  2
)
check(
  initial,
  tex`\directlua{callback.register("process_input_buffer",function(s) token.get_macro("probe") return s end)}
\relax`,
  1
)
check(initial, tex`\tracingassigns=1 \gdef\probe{B}`, 3)
check(initial, tex`\tracingassigns=1 \tracingrestores=1 {\def\probe{B}}`, 1)

{
  const j = runJob(page + tex`\ifcsname neverdefined\endcsname\fi` + page)
  assert.ok(j.pages[1].missing.includes("neverdefined"))
}

// A direct write must replace the digest even if TeX skipped the usual
// definition. The intervening page has no use of the name.
function directWrite(setup, control, action, inspect, key) {
  const run = (body) => runJob([setup, body, "", inspect, ""].join(page + "\n"))
  const original = run(control)
  const edited = run(action)
  assert.match(original.log.join(" "), /SAME/)
  assert.match(edited.log.join(" "), /CHANGED/)
  const [before, after] = edited.records.map((r) =>
    r.rows.find((row) => row.key === key)
  )
  assert.equal(after.flags, 7, action)
  assert.notDeepEqual([after.lo, after.hi], [before.lo, before.hi], action)
  const a = trace(original),
    b = trace(edited)
  for (const [old, next] of [
    [a, b],
    [b, a],
  ])
    assert.deepEqual(
      differences(old, next).blockers.slice(1, 3),
      [`key ${key}`, `key ${key}`],
      action
    )
}

// The first assignment of nullfont matches the outer binding. With no
// save, filling in the font id changes the outer binding itself.
const fontSetup = tex`\directlua{
  local id = font.define({name="test",size=65536,characters={[65]={width=65536,height=65536,depth=0}}})
  callback.register("define_font",function() return id end)}
  \font\base=test \let\foo\nullfont {\font\warm=test }`
for (const action of [
  tex`\font\foo=test `,
  tex`\letterspacefont\foo=\base 10 `,
  tex`\copyfont\foo=\base `,
]) {
  // Allocate the same new font in both runs for the last two commands.
  // Force a save in the control with a different binding.
  directWrite(
    fontSetup,
    action.startsWith("\\font") ? "" : tex`{\let\foo\relax${action}}`,
    `{${action}}`,
    tex`\message{\ifx\foo\nullfont SAME\else CHANGED\fi}`,
    "foo"
  )
}
check(tex`\let\probe\nullfont`, tex`{\let\probe\nullfont}`, 1)

// Enable a primitive for a name that has an existing undefined digest.
directWrite(
  tex`\let\foorelax\missing`,
  "",
  tex`\directlua{tex.enableprimitives("foo",{"relax"})}`,
  tex`\message{\ifx\foorelax\relax CHANGED\else SAME\fi}`,
  "foorelax"
)

// Errors forbid reuse. Check that the scanner still reports a missing
// destination and detects outer commands in unexpanded and skipped text.
for (const [action, message] of [
  [tex`\def1{A}`, "Missing control sequence inserted"],
  [tex`\def\other{\probe}`, "Forbidden control sequence"],
  [tex`\iffalse\probe\fi`, "Incomplete"],
]) {
  const j = job(tex`\outer\def\probe{} ${page}
${action}${page}`)
  assert.equal(
    j.api.step(["--ini", "--interaction=nonstopmode", "main.tex"]).reason,
    "page"
  )
  assert.equal(j.api.step().reason, "page")
  assert.ok(j.log.join("\n").includes(message), j.log.join("\n"))
  if (action.includes("\\probe")) assert.equal(flags(j.records[1]), 1)
}

// The control sequence token survives in a list. Its meaning at the
// eventual expansion matters even after a temporary replacement.
function pair(first, later, expected = /^key /) {
  const run = (n) => trace(runJob(first(n) + "\n" + page + "\n" + later))
  const a = run(1),
    b = run(2)
  for (const [old, next] of [
    [a, b],
    [b, a],
  ])
    assert.match(differences(old, next).blockers[0], expected, later)
}
for (const steps of ["", page, page + page]) {
  pair(
    (n) => tex`\def\probe{${n}}\toks1={\probe}`,
    tex`{\def\probe{0}{\def\probe{9}}}${page}${steps}\shipout\hbox{\vrule width \the\toks1 pt height 1pt}`,
    /^key probe$/
  )
  pair(
    (n) => tex`\def\probe{${n}}`,
    tex`{\def\probe{0}${page}${steps}}\shipout\hbox{\vrule width \probe pt height 1pt}`,
    /^key probe$/
  )
}
for (const [slot, unit] of [
  ["count", ""],
  ["attribute", ""],
  ["dimen", "pt"],
]) {
  const register = "\\" + slot + "60000"
  pair(
    (n) => tex`${register}=${n}${unit} `,
    tex`{${register}=0${unit} }${page}${page}\edef\other{\the${register}}${page}`
  )
}
pair(
  (n) => tex`\count60000=${n} `,
  tex`{\directlua{tex.count[60000]=9}}${page}\count1=\count60000 ${page}`
)
for (const op of [tex`\advance`, tex`\multiply`, tex`\divide`])
  pair((n) => tex`\count60000=${n} `, tex`${op}\count60000 by 2 ${page}`)
pair(
  (n) => tex`\count60000=${n} `,
  tex`\directlua{tex.count[1]=tex.count[60000]}${page}`
)
pair(
  (n) =>
    tex`\def\probe{0}{\def\probe{1}${n === 1 ? "" : "\\global\\def\\probe{1}"}`,
  tex`}\count1=\probe\relax${page}`,
  /^boundary$/
)
console.log("Assignment destinations and later reads OK")

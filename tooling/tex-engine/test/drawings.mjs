// Pictures in page lists over two runs: an early edit, and later pages that are the
// same or that the record says to make again. And what lists say about boxes and
// colours that only real pages have.
//
//     node drawings.mjs OUT
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { differences } from "./reuse.mjs"
import { runJob, trace } from "./trace.mjs"

const tex = String.raw
const folder = join(import.meta.dirname, "../tex")
const lua = Object.fromEntries(
  readdirSync(folder).map((name) => [name, readFileSync(join(folder, name))])
)
// One white pixel.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==",
  "base64"
)
const group = "/Group << /S /Transparency /I true >>"
const start = tex`\catcode35=6 \directlua{
luatexbase = { new_attribute = function() return 77 end,
  add_to_callback = function(name, f)
    if name == "pre_shipout_filter" then shipping = f else callback.register(name, f) end
  end }
dofile("pages.lua")}
\hsize=100pt \vsize=50pt \parindent=0pt
\def\ship#1{\setbox0\vbox{\hbox{#1}}\directlua{shipping(tex.box[0])}\shipout\box0 }
\def\space{ }
\def\last{\the\lastsavedboxresourceindex}
\def\black{\vrule height 5pt width 30pt depth 0pt\relax}
`

const run = (body) =>
  runJob(start + body, { ...lua, "a.png": png, "b.png": png })

/** The records of a list: tags, with the texts in them. */
function recordsOf(bytes) {
  const view = Buffer.from(bytes)
  const records = []
  for (let at = 16; at < view.length;) {
    const [tag, length] = [view[at], view.readUInt32LE(at + 1)]
    records.push({ tag, data: view.subarray(at + 5, at + 5 + length) })
    at += 5 + length
  }
  return records
}
const unknown = 0x24
const form = 0x2b
const textOf = (page) =>
  recordsOf(page.bytes).map(({ tag, data }) => [tag, data.toString("latin1")])
const isDrawn = (page) =>
  !textOf(page).some(([tag, data]) => tag === unknown || (tag === 3 && data))

const results = []
/**
 * Both runs differ on an early page only. After each page, either the record says
 * that the runs are not the same, or no later page may differ.
 */
function pair(name, make, a, b, { from, blocked } = {}) {
  const [old, next] = [run(make(a)), run(make(b))]
  assert.equal(old.pages.length, next.pages.length, name)
  const { blockers } = differences(trace(old), trace(next))
  const differing = old.pages.map(
    ({ bytes }, i) => !Buffer.from(bytes).equals(next.pages[i].bytes)
  )
  if (process.env.SHOW) console.log(name, blockers, differing)
  const stale = blockers.flatMap((blocker, i) =>
    !blocker && differing.slice(i + 1).some(Boolean) ? i + 1 : []
  )
  if (stale.length > 0)
    results.push(`${name}: stale after page ${stale.join()}`)
  // The check itself has to see something.
  if (from !== undefined && !differing[from - 1])
    results.push(`${name}: page ${from} is the same`)
  if (blocked === false && blockers.slice(1).some(Boolean))
    results.push(`${name}: needs no other pages, but ${blockers.join()}`)
}
function alone(name, body, page, expected) {
  const { pages } = run(body)
  const actual = isDrawn(pages[page - 1])
  if (actual !== expected)
    results.push(`${name}: page ${page} is ${expected ? "not " : ""}drawn`)
  return pages[page - 1]
}
const between = tex`\ship{\black}\ship{\black\black}\ship{\black}`

// Boxes.
for (const setting of ["attr", "resources"]) {
  const inside = tex`${setting === "attr" ? "" : tex`\pdfextension literal{/a gs}`}\black`
  for (const how of [tex`\immediate`, ""]) {
    pair(
      `a local xform${setting} at a ${how ? "written" : "saved"} box`,
      (
        text
      ) => tex`{\pdfvariable xform${setting}{${text}}\setbox0\hbox{${inside}}%
${how}\saveboxresource0 \xdef\mine{\last}}\ship{\black}${between}\ship{\useboxresource\mine}`,
      setting === "attr" ? "" : "/ExtGState << /a << /ca 1 >> >>",
      setting === "attr" ? group : "/ExtGState << /a << /ca .5 >> >>",
      how ? { from: 5 } : {}
    )
    pair(
      `a local xform${setting} where a ${how ? "written" : "saved"} box is used first`,
      (
        text
      ) => tex`\setbox0\hbox{${inside}}${how}\saveboxresource0 \xdef\mine{\last}%
{\pdfvariable xform${setting}{${text}}\ship{\useboxresource\mine}}${between}\ship{\useboxresource\mine}`,
      "",
      setting === "attr" ? group : "/ExtGState << /a << /ca .5 >> >>",
      how ? {} : { from: 5 }
    )
  }
}
const saves = (inside) => tex`\setbox0\hbox{${inside}}\saveboxresource0 `
pair(
  "colours that a box leaves open, which no page has",
  (color) =>
    tex`${saves(color + tex`\black`)}\ship{\black}${between}${saves(tex`\black`)}\ship{\useboxresource\lastsavedboxresourceindex}`,
  "",
  tex`\pdfextension colorstack 0 push{1 0 0 rg}`,
  {}
)
pair(
  "colours that a box leaves open, on a page",
  (color) =>
    tex`${saves(color + tex`\black`)}\ship{\useboxresource\lastsavedboxresourceindex}${between}${saves(
      tex`\pdfextension colorstack 0 push{0 1 0 rg}\black\pdfextension colorstack 0 pop\black`
    )}\ship{\useboxresource\lastsavedboxresourceindex}`,
  "",
  tex`\pdfextension colorstack 0 push{1 0 0 rg}`,
  { from: 5 }
)
pair(
  "what a box has in it",
  (inside) =>
    tex`${saves(inside)}\xdef\mine{\last}\ship{\black}${between}\ship{\useboxresource\mine}`,
  tex`\black`,
  tex`\pdfextension literal{0 0 5 5 re f}`,
  { from: 5 }
)
pair(
  "what a box in a box has in it",
  (inside) =>
    tex`${saves(inside)}${saves(tex`\useboxresource\last`)}\xdef\mine{\last}\ship{\black}${between}\ship{\useboxresource\mine}`,
  tex`\black`,
  tex`\pdfextension literal{0 0 5 5 re f}`,
  { from: 5 }
)
const mask = (inside, more = "") =>
  tex`\setbox0\hbox{${inside}}\immediate\saveboxresource attr{${group}${more}}0
\edef\next{\pdfvariable pageresources{/ExtGState << /soft << /SMask << /S /Luminosity /G \last\space 0 R >> >> >>}}\next
\ship{\black}${between}\ship{\pdfextension literal{/soft gs}\black}`
pair(
  "a mask",
  (inside) => mask(inside),
  tex`\black`,
  tex`\pdfextension literal{1 g 0 0 5 5 re f}\black`,
  { from: 5 }
)
pair(
  "a mask that lists have no room for",
  (more) => mask(tex`\black`, more),
  `/X (${("x".repeat(1024) + "%\n").repeat(64)})`,
  "",
  { from: 5 }
)

// Images.
const image = (file, more = "") =>
  tex`\setbox1\hbox{\saveimageresource ${more}{${file}}\useimageresource\lastsavedimageresourceindex}`
pair(
  "the file of an image",
  (file) => tex`${image(file)}\ship{\black}${between}\ship{\copy1 }`,
  "a.png",
  "b.png",
  { from: 5 }
)
pair(
  "how an image is changed on the first page that has it",
  (gamma) =>
    tex`\pdfvariable gamma=1000 \pdfvariable imagegamma=2200 ${image("a.png")}{\pdfvariable imageapplygamma=${gamma}\ship{\copy1 }}${between}\ship{\copy1 }`,
  "0 ",
  "1 ",
  { from: 5 }
)

// PGF's transparency: names in a macro that grows, in an object that comes last.
pair(
  "what PGF says about transparency",
  (value) => tex`\expandafter\gdef\csname pgf@sys@pdf@extgs@objnum\endcsname{9}
\pdfvariable pageresources{/ExtGState 9 0 R}
\expandafter\gdef\csname pgf@sys@pgf@resource@list@extgs\endcsname{/a << /ca ${value} >>}
\ship{\black}${between}\ship{\pdfextension literal{/a gs}\black}`,
  ".5",
  ".7",
  { from: 5 }
)

// Colour stacks over pages.
pair(
  "a colour that a page leaves open",
  (color) =>
    tex`\ship{\pdfextension colorstack 0 push{${color}}\black}${between}\ship{\black}`,
  "1 0 0 rg 1 0 0 RG",
  "0 1 0 rg 0 1 0 RG",
  { from: 5 }
)
pair(
  "another stack that a page leaves open",
  (color) => tex`\directlua{pdf.newcolorstack("", "direct", true)}%
\ship{\pdfextension colorstack 1 push{${color}}\black}${between}\ship{\black}`,
  "1 0 0 rg",
  "0 1 0 rg",
  { from: 5 }
)
pair(
  "operators that end on their page",
  (size) =>
    tex`\ship{\pdfextension literal{0 0 ${size} 5 re f}}${between}\ship{\black}`,
  "5",
  "6",
  { blocked: false }
)

// One run.
alone(
  "turned pages",
  tex`\pdfvariable pagesattr{/Rotate 90}\ship{\black}`,
  1,
  false
)
alone(
  "turned pages from Lua",
  tex`\directlua{pdf.setpagesattributes("/Rotate 90")}\ship{\black}`,
  1,
  false
)
alone(
  "a box whose group ends before its page",
  tex`{\pdfvariable xformattr{${group}}${saves(tex`\black`)}\xdef\mine{\last}}\ship{\useboxresource\mine}`,
  1,
  false
)
alone(
  "a box that gets a group after it was saved",
  tex`${saves(tex`\black`)}\pdfvariable xformattr{${group}}\ship{\useboxresource\lastsavedboxresourceindex}`,
  1,
  false
)
{
  const page = alone(
    "a box with the group of all boxes",
    tex`\pdfvariable xformattr{${group}}${saves(tex`\black`)}\ship{\useboxresource\lastsavedboxresourceindex}`,
    1,
    true
  )
  assert.ok(
    textOf(page).some(([tag, data]) => tag === form && data.includes("/Group"))
  )
}
{
  // LuaTeX starts a page with the last colour only, and "rg" says nothing about lines.
  const push = (color) => tex`\pdfextension colorstack 0 push{${color}}`
  const [, second] = run(
    tex`\ship{${push("1 0 0 rg 1 0 0 RG")}${push("0 0 1 rg")}}\ship{\black\pdfextension colorstack 0 pop\black}`
  ).pages
  const colors = textOf(second).flatMap(([tag, data]) =>
    tag === 0x22 ? data.charCodeAt(0) + " " + data.slice(6) : []
  )
  const expected = ["1 1 0 0 rg 1 0 0 RG", "1 0 g 0 G", "0 0 0 1 rg", "2 "]
  if (colors.join() !== expected.join())
    results.push("the colour at the start of a page: " + colors.join())
}
{
  // LuaTeX does not take a colour away that was set and not pushed.
  const [, second] = run(
    tex`\ship{\pdfextension colorstack 0 set{1 0 0 rg 1 0 0 RG}}\ship{\pdfextension colorstack 0 pop\black}`
  ).pages
  if (
    textOf(second).some(([tag, data]) => tag === 0x22 && data[0] === "\u0002")
  )
    results.push("a colour that was set ends with a pop")
}
{
  const { log } = run(tex`\def\one{\two}\def\two{2}
\catcode64=11 \directlua{
  local function show(name) texio.write_nl("term and log", name .. "=" .. tostring((tex.host_macro(name)))) end
  show("one") show("relax") show("hbox") show("nowhere") show("hsize")
  texio.write_nl("term and log", "defined=" .. tostring(token.is_defined("nowhere")))}
\ship{\black}`)
  for (const line of [
    "one=->\\two ",
    "relax=nil",
    "hbox=nil",
    "nowhere=nil",
    "hsize=nil",
    "defined=false",
  ])
    if (!log.join("\n").includes(line))
      results.push("tex.host_macro: no " + line)
}

assert.deepEqual(results, [])
process.exitCode = 0
console.log("Pictures over two runs OK")

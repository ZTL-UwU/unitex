import { expect, test } from "vitest"

import { complete, describeCall, explain, open } from "./harness.ts"

const files = {
  "main.typ": "",
  "chapters/one.typ": `= The *first* chapter <one>
$ x $ <equation>
#figure(image("../figures/a cat.png"), caption: [A cat]) <cat>
/// Greets someone.
///
/// - name (str): Who it is.
#let greet(name, loud: false) = [Hello #name]
`,
  "figures/a cat.png": new Uint8Array([1, 2, 3]),
  "refs.bib": `@book{knuth84,
  author = {Donald Knuth}, title = {The {TeX}book}, year = 1984, publisher = {A}
}
@article{noether, author = {Emmy Noether}, title = {Invariante Variationsprobleme}, year = 1918, journal = {B} }
`,
}
const start = `#import "chapters/one.typ": greet
#include "chapters/one.typ"
#bibliography("refs.bib")
`

test("completes what the caret needs", async () => {
  const opened = await open(files)
  const check = async (line: string) => complete(opened, start + line)

  const functions = await check("#head|")
  expect(functions.labels.slice(0, 2)).toEqual(["heading", "heading[]"])
  expect(functions.accept("heading")).toBe("#heading(${1:})")
  expect(functions.items[0]).toMatchObject({
    kind: "function",
    isSnippet: true,
    asksAgain: true,
    describesCall: true,
  })
  expect(functions.items[0]!.hint!.length).toBeLessThanOrEqual(40)

  // The name alone comes last.
  const { labels } = await check("#foot|")
  expect(labels.slice(0, 3)).toEqual(["footnote[]", "footnote()", "footnote"])
  expect((await check("#figu|")).labels[0]).toBe("figure()")

  const parameters = await check("#text(|)")
  expect(parameters.items[0]).toMatchObject({ kind: "parameter" })
  expect(parameters.find("fill")).toMatchObject({
    kind: "parameter",
    hint: "color",
    documentation: expect.stringMatching(/^The glyph fill paint\./),
  })
  expect(parameters.accept("fill")).toBe("#text(fill: ${1:})")
  expect((await check("#table(col|)")).labels.slice(0, 2)).toEqual([
    "columns",
    "column-gutter",
  ])
  expect((await check("#text(fill: red, we|)")).labels[0]).toBe("weight")
  expect((await check("#set page(mar|)")).accept("margin")).toBe(
    "#set page(margin: ${1:})"
  )

  // Colours before `read`, and `center` before `cbor`.
  const colors = await check("#text(fill: |)")
  expect(colors.labels.slice(0, 3)).toEqual(["aqua", "black", "blue"])
  expect((await check("#text(fill: re|)")).labels[0]).toBe("red")
  expect((await check("#align(ce|)")).labels[0]).toBe("center")
  expect((await check("#table(align: |)")).labels.slice(0, 2)).toEqual([
    "bottom",
    "center",
  ])

  // Not twice the quotes.
  const strings = await check('#text(weight: "se|")')
  expect(strings.accept('"semibold"')).toBe('#text(weight: "semibold")')

  const maths = await check("$ alp| $")
  expect(maths.items[0]).toMatchObject({
    label: "alpha",
    kind: "symbol",
    hint: "α",
  })
  expect((await check("$ arrow.r.dou| $")).labels[0]).toBe("double")
  expect((await check('#"abc".|')).labels).toContain("split")
  expect((await check("#show head|")).accept("heading")).toBe(
    "#show heading: ${1:}"
  )
})

test("asks for nothing in prose", async () => {
  const opened = await open(files)
  for (const line of ["Hello wor|", "Note: |", "One, |", "(|", '"|', "a.|"]) {
    const { labels } = await complete(opened, start + line)
    expect(labels, line).toEqual([])
  }
})

test("completes labels and citations from other files", async () => {
  const opened = await open(files)
  const all = await complete(opened, `${start}See @|`)
  expect(all.labels.toSorted()).toEqual([
    "cat",
    "equation",
    "knuth84",
    "noether",
    "one",
  ])
  expect(all.find("one")).toMatchObject({ kind: "label" })
  expect(all.find("cat")).toEqual(
    expect.objectContaining({ hint: "A cat", documentation: undefined })
  )
  expect(all.find("knuth84")).toMatchObject({
    kind: "citation",
    hint: "The TeXbook",
  })
  const byTitle = await complete(opened, `${start}See @inv| there`)
  expect(byTitle.accept("noether")).toBe("See @noether there")
  expect((await complete(opened, `${start}#link(<on|>)`)).accept("one")).toBe(
    "#link(<one>)"
  )
})

test("completes what another file defines", async () => {
  const opened = await open(files)
  const call = await complete(opened, `${start}#gre|`)
  expect(call.accept("greet")).toBe("#greet(${1:})")
  const names = await complete(opened, '#import "chapters/one.typ": |')
  expect(names.labels).toContain("greet")
})

test("completes the paths of files", async () => {
  const opened = await open({ ...files, "lib.typ": "", "data.csv": "a,b" })
  const paths = async (line: string, path?: string) => {
    const { labels } = await complete(opened, line, path)
    return labels
  }
  expect(await paths('#import "|')).toEqual(["chapters/one.typ", "lib.typ"])
  expect(await paths('#include "|"')).toEqual(["chapters/one.typ", "lib.typ"])
  expect(await paths('#image("|")')).toEqual(["figures/a cat.png"])
  expect(await paths('#figure(image("|"))')).toEqual(["figures/a cat.png"])
  expect(await paths('#bibliography(("x.bib", "|"))')).toEqual(["refs.bib"])
  expect(await paths('#csv("|")')).toEqual(["data.csv"])
  expect(await paths('We import "|"')).toEqual([])
  expect(await paths('#import "|"', "chapters/one.typ")).toEqual(
    ["../main.typ", "../lib.typ"].sort()
  )
  expect(await paths('#import "/|"', "chapters/one.typ")).toEqual([
    "/lib.typ",
    "/main.typ",
  ])
  const outside = await complete(opened, "#image(|)")
  expect(outside.labels.slice(0, 2)).toEqual(["figures/a cat.png", "alt"])
  expect(outside.accept("figures/a cat.png")).toBe(
    '#image("figures/a cat.png")'
  )
  expect(outside.items.filter(({ kind }) => kind === "file")).toHaveLength(1)
  const inside = await complete(opened, '#image("fig|x.png", width: 1cm)')
  expect(inside.accept("figures/a cat.png")).toBe(
    '#image("figures/a cat.png", width: 1cm)'
  )
})

test("completes fonts", async () => {
  const opened = await open(files)
  const inside = await complete(opened, '#set text(font: "lib|")')
  expect(inside.accept("Libertinus Serif")).toBe(
    '#set text(font: "Libertinus Serif")'
  )
  const outside = await complete(opened, "#set text(font: |)")
  expect(outside.labels[0]).toBe("DejaVu Sans Mono")
  expect(outside.accept("Libertinus Serif")).toBe(
    '#set text(font: "Libertinus Serif")'
  )
  // What else can go there.
  expect(outside.labels.length).toBeGreaterThan(50)
  expect((await complete(opened, 'The font: "|"')).labels).toEqual([])
})

test("counts columns behind an emoji in UTF-16 units", async () => {
  const opened = await open(files)
  const emoji = await complete(opened, `${start}😀 é 𝒜 #hea|`)
  expect(emoji.accept("heading")).toBe("😀 é 𝒜 #heading(${1:})")
  // Tinymist takes these for ends of lines, and the editor does not.
  const odd = await complete(opened, `a\u2028b\f\n😀 #hea|`)
  expect(odd.accept("heading")).toBe("😀 #heading(${1:})")
  const sameLine = await complete(opened, `a\u2028b #hea|`)
  expect(sameLine.accept("heading")).toBe("a\u2028b #heading(${1:})")
})

test("says what changes elsewhere", async () => {
  const opened = await open(files)
  const { items } = await complete(opened, "one\n😀 $ x.| $")
  const item = items.find(({ label }) => label === "abs")!
  // x. becomes abs(x), of which `edits` is all but the caret.
  expect(item).toMatchObject({ insert: "" })
  expect(item.edits).toEqual([
    { line: 2, column: 6, endLine: 2, endColumn: 6, text: "abs(" },
    { line: 2, column: 7, endLine: 2, endColumn: 8, text: ")" },
  ])
})

test("explains what is under the pointer", async () => {
  const opened = await open(files)
  const heading = (await explain(opened, "#hea|ding[a]"))!
  expect(heading.blocks[0]).toMatch(/^```typst\n#let heading\(/)
  expect(heading.blocks[1]).toMatch(/^A section heading\./)
  expect(heading.blocks.join("\n")).not.toContain("Named Parameters")
  const own = await explain(opened, `${start}#gre|et("you")`)
  expect(own!.blocks.join("\n")).toContain("Greets someone.")
  const book = await explain(opened, `${start}See @knu|th84`)
  expect(book!.blocks.join("\n")).toContain("Knuth")
  expect(await explain(opened, "Hel|lo")).toBeNull()
})

test("describes a call and the parameter at the caret", async () => {
  const opened = await open(files)
  const named = (
    at: { label: string; parameters: { start: number; end: number }[] },
    index = 0
  ) => {
    const { start, end } = at.parameters[index]!
    return at.label.slice(start, end)
  }
  const own = (await describeCall(opened, `${start}#greet("a|")`))!
  expect(own.label).toBe("greet(name: str, loud: false) -> str")
  expect(own.active).toBe(0)
  expect(named(own)).toBe("name:")
  expect(own.parameters[0]!.documentation).toContain("Who it is.")

  const long = (await describeCall(opened, "#text(fill: r|ed)[a]"))!
  expect(long.label.length).toBeLessThan(500)
  expect(named(long, long.active)).toBe("fill: color")
  expect(long.label).toMatch(/^text\(text, alternates, .*, weight\) -> text$/)
  expect(await describeCall(opened, "Hello (wor|ld)")).toBeNull()
})

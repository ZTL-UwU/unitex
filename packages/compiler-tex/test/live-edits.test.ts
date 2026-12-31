import { projectPath } from "@unitex/project-model"
import { expect } from "vitest"
import { done, test } from "./session.ts"
import { article, lettersOf, write } from "./setup.ts"

const long = (problem: string) =>
  article(
    Array.from(
      { length: 25 },
      (_, i) => `Page ${i + 1}. ${i === 4 ? problem : ""}\\newpage`
    ).join("\n"),
    "\\newcommand{\\bell}{fixed}"
  )

test("keeps, moves and drops errors before the idle check", async ({
  open,
}) => {
  let source = long("\\unknown")
  const bench = await open({ "main.tex": source })
  expect((await bench.compile()).last).toEqual(done(false))
  for (const [from, to, line] of [
    ["Page 20.", "Twenty.", 8],
    ["Page 2.", "\nTwo.", 9],
    ["Page 5.", "Five.", 9],
    ["\\unknown", "\\be", 9],
    ["\\be\\newpage", "\\bell\\newpage", 0],
    ["\\bell\\newpage", "fixed\\newpage", 0],
  ] as const) {
    source = source.replace(from, to)
    const result = await bench.compile({ "main.tex": source })
    const messages = result.events.flatMap((e) =>
      e.type === "diagnostics"
        ? [
            e.items
              .filter((i) => i.severity === "error")
              .map((i) => i.range?.line),
          ]
        : []
    )
    const expected = line ? [line] : []
    expect(messages, from).toEqual([expected, expected])
    expect(result.previews[0]?.complete).toBe(false)
    expect(result.last).toEqual(done(!line))
  }
})

test("refuses an unreviewed load even after the edited page", async ({
  open,
}) => {
  const source = long(String.raw`\directlua{x=42}`)
  const bench = await open({ "main.tex": source })
  await bench.compile()
  const result = await bench.compile({
    "main.tex": source.replace("Page 2.", "Two."),
  })
  expect(result.events.filter((e) => e.type === "diagnostics")).toHaveLength(1)
  expect(result.last).toEqual(done(true))
})

test("a new edit interrupts a stop and the next run includes both edits", async ({
  open,
}) => {
  const initial = long("")
  const bench = await open({ "main.tex": initial })
  await bench.compile()
  const first = initial.replace("Page 3.", "Three.")
  const second = first.replace("Page 20.", "Twenty.")
  const { session } = bench
  session.update(write({ "main.tex": first }))
  const events = []
  for await (const e of session.compile({ revision: 1 })) {
    events.push(e)
    if (e.type === "diagnostics") {
      session.update(write({ "main.tex": second }))
      session.cancel()
    }
  }
  expect(events.at(-1)?.type).toBe("cancelled")
  const result = await bench.compile({}, { viewport: { first: 19, last: 19 } })
  expect(result.last).toEqual(done(true))
  expect(result.previews[0]!.pages.map((p) => p.page)).toEqual([19])
  const full = await bench.compile({}, { fullPreview: true })
  const pages = full.previews.flatMap((p) => p.pages)
  expect(lettersOf(pages.find((p) => p.page === 2)!)).toContain("Three")
  expect(lettersOf(pages.find((p) => p.page === 19)!)).toContain("Twenty")
  expect((await session.export("pdf")).data?.length).toBeGreaterThan(0)
})

test("shows a changed picture before the document is settled", async ({
  open,
}) => {
  const source = article(
    String.raw`Text.
\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}
\newpage
Next page.`,
    "\\usepackage{tikz}"
  )
  const bench = await open({ "main.tex": source })
  await bench.compile()
  const result = await bench.compile(
    { "main.tex": source.replace("circle (1)", "circle (2)") },
    { viewport: { first: 0, last: 0 } }
  )
  const [first] = result.previews
  expect(first).toMatchObject({ complete: false, incomplete: false })
  expect(first!.pages).toMatchObject([{ page: 0, pdf: null }])
  expect(result.previews.every(({ pdf }) => pdf === undefined)).toBe(true)
  expect(result.last).toEqual(done(true))
})

test("keeps a page from the PDF until the PDF with the new text is ready", async ({
  open,
}) => {
  // A list has no operators for text.
  const source = article(String.raw`Text.
\pdfextension literal page{0 Tr}
\newpage
Next page.`)
  const bench = await open({ "main.tex": source })
  const initial = await bench.compile()
  expect(initial.previews.some((o) => o.pdf)).toBe(true)
  const result = await bench.compile(
    { "main.tex": source.replace("Text.", "Edited.") },
    { viewport: { first: 0, last: 0 } }
  )
  expect(result.previews[0]).toMatchObject({
    complete: false,
    incomplete: true,
  })
  expect(result.previews[0]!.pages.some((p) => p.page === 0)).toBe(false)
  expect(result.previews.at(-1)).toMatchObject({
    complete: true,
    incomplete: false,
  })
  expect(
    result.previews.some((o) => o.pdf && o.pages.some((p) => p.pdf?.page === 0))
  ).toBe(true)
  expect(result.last).toEqual(done(true))
})

test("a change in view goes out before the other visible page", async ({
  open,
}) => {
  const source = long("")
  const bench = await open({ "main.tex": source })
  await bench.compile()
  const result = await bench.compile(
    { "main.tex": source.replace("Page 5.", "Visible.") },
    { viewport: { first: 4, last: 5 } }
  )
  expect(result.previews[0]!.pages.map((p) => p.page)).toEqual([4])
  expect(lettersOf(result.previews[0]!.pages[0]!)).toContain("Visible")
  expect(result.last).toEqual(done(true))
})

test("a retained page cannot read a stale macro", async ({ open }) => {
  const before = long("\\gdef\\stored{Old}")
  const bench = await open({ "main.tex": before })
  await bench.compile()
  const changed = before.replace("{Old}", "{New}")
  const { session } = bench
  session.update(write({ "main.tex": changed }))
  for await (const event of session.compile({ revision: 1 })) {
    if (event.type === "diagnostics") session.cancel()
  }
  const result = await bench.compile(
    { "main.tex": changed.replace("Page 20.", "\\stored.") },
    { viewport: { first: 19, last: 19 } }
  )
  expect(result.last).toEqual(done(true))
  const shown = result.previews
    .flatMap((p) => p.pages)
    .filter((p) => p.page === 19)
  expect(shown.length).toBeGreaterThan(0)
  for (const page of shown) expect(lettersOf(page)).toContain("New")
})

for (const action of ["cancel", "close"] as const) {
  test(`${action} at a stop and reject a simultaneous export`, async ({
    open,
  }) => {
    const source = long("")
    const bench = await open({ "main.tex": source })
    await bench.compile()
    const { session } = bench
    session.update(write({ "main.tex": source.replace("Page 2.", "Changed.") }))
    const events = []
    for await (const event of session.compile({ revision: 1 })) {
      events.push(event)
      if (event.type !== "diagnostics") continue
      await expect(session.export("pdf")).rejects.toMatchObject({
        data: { reason: "usage" },
      })
      await session[action]()
    }
    expect(events.at(-1)?.type).toBe("cancelled")
    if (action === "cancel") {
      expect((await session.export("pdf")).data?.length).toBeGreaterThan(0)
      expect((await bench.compile()).last).toEqual(done(true))
    }
  })
}

test("moves kept links, destinations and source jumps with a page", async ({
  open,
}) => {
  // Bypass LaTeX's absolute shipout counter. A normal page counter is
  // read again on the following page and correctly prevents this join.
  const source = (extra: boolean) =>
    article(String.raw`\ExplSyntaxOn\let\rawship\tex_shipout:D\ExplSyntaxOff
\def\one#1{\rawship\vbox{\hbox{#1}}}
\one{First}
\one{Second}
${extra ? "\\one{Extra} " : ""}\one{Third}
\one{Fourth}
\one{Fifth}
\pdfextension dest name{here} xyz Target.\newpage
Seventh.\newpage
\leavevmode\pdfextension startlink attr{/Border[0 0 0]} goto name{here}Link\pdfextension endlink\newpage
FinalPosition.`)
  const bench = await open({ "main.tex": source(false) })
  const initial = await bench.compile()
  expect(initial.last).toEqual(done(true))
  const pages = initial.previews.flatMap((p) => p.pages)
  const links = pages.find((p) => p.page === 7)!.links
  const destinations = pages.find((p) => p.page === 5)!.destinations
  expect(links).toHaveLength(1)
  expect(destinations).toHaveLength(1)
  for (const offset of [1, 0]) {
    const changed = source(!!offset)
    const { session } = bench
    session.update(write({ "main.tex": changed }))
    const sent = []
    let messages = 0
    for await (const event of session.compile({ revision: 3 - offset })) {
      if (event.type === "diagnostics" && ++messages === 1) {
        const jump = await session.sourceToPage!({
          path: projectPath("main.tex"),
          line:
            changed
              .split("\n")
              .findIndex((line) => line.includes("FinalPosition")) + 1,
          column: 8,
        })
        expect(jump[0]?.page).toBe(8 + offset)
      }
      if (
        event.type === "preview" &&
        event.output.kind === "drawn-pages" &&
        !event.output.complete
      )
        sent.push(...event.output.pages)
    }
    expect(messages).toBe(2)
    expect(sent.find((p) => p.page === 7 + offset)?.links).toEqual(links)
    expect(sent.find((p) => p.page === 5 + offset)?.destinations).toEqual(
      destinations
    )
  }
})

test("keeps the input and parent files of warnings after inserting lines", async ({
  open,
}) => {
  const part = String.raw`Page 1.\newpage
Page 2.\newpage
Page 3. \ref{missing}.`
  const bench = await open({
    "main.tex": article("\\input{part}"),
    "part.tex": part,
  })
  await bench.compile()
  const result = await bench.compile({
    "part.tex": "\n\n" + part.replace("Page 1.", "Edited."),
  })
  const lists = result.events.flatMap((e) =>
    e.type === "diagnostics" ? [e.items] : []
  )
  expect(lists).toHaveLength(2)
  expect(lists[0]).toEqual(lists[1])
  expect(lists[0]).toMatchObject([
    { file: { in: "project", path: "part.tex" }, range: { line: 5 } },
    { file: { in: "project", path: "main.tex" }, range: null },
  ])
})

test("a duplicate error on one line prevents an ambiguous stop", async ({
  open,
}) => {
  const source = long("\\oops\\oops")
  const bench = await open({ "main.tex": source })
  await bench.compile()
  const result = await bench.compile({
    "main.tex": source.replace("Page 2.", "Edited."),
  })
  const lists = result.events.flatMap((e) =>
    e.type === "diagnostics" ? [e.items] : []
  )
  expect(lists).toHaveLength(1)
  expect(lists[0]).toMatchObject([{ severity: "error", range: { line: 8 } }])
  expect(result.last).toEqual(done(false))
})

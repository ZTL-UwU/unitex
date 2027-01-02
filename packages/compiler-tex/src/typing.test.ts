import { afterEach, describe, expect, test, vi } from "vitest"

import { article, follow, open } from "../test/clean-session.ts"
import { differences } from "../test/driver-oracle.ts"
import type { Bench } from "../test/node-session.ts"
import { Engine } from "./engine.ts"
import { typing } from "./session.ts"
import { Texlive, TexliveError } from "./texlive.ts"

const tex = String.raw
/** What luaotfload has in its cache. It writes Lua beside what it makes itself. */
const fontCaches = tex`\directlua{
  local folder = "/var/lib/texmf/luatex-cache/generic/fonts/otl"
  for name in lfs.dir(folder) do
    texio.write_nl((name:find("lua$") and "REBUILT " or "CACHE ") .. name)
  end
}`

const footnote = tex`\footnote{A note with \textit{italic}.}`
const heading = tex`\section*{Heading}`
const small = tex`{\small Small} {\scriptsize smaller} {\tiny smallest}`

test.each([
  ["text", tex`\textbf{bold} \textit{italic}`, "lmroman10-bold"],
  ["a footnote", footnote, "lmroman8-regular"],
  ["a bold heading", heading, "lmroman12-bold"],
  ["small text", small, "lmroman5-regular"],
])("takes the fonts of %s from TeX Live's cache", async (_, body, font) => {
  const text = (word: string) => article(tex`${word} ${body} ${fontCaches}`)
  const bench = open({ "main.tex": text("One") })
  const logs: string[] = []
  const { take } = bench.viewer
  bench.viewer.take = (event) => {
    take.call(bench.viewer, event)
    if (event.type === "log") logs.push(event.text)
  }
  await bench.compile()
  bench.change({ "main.tex": text("Two") })
  await bench.compile()
  expect(bench.viewer.errors).toEqual([])
  expect(logs).not.toHaveLength(0)
  for (const log of logs) {
    expect(log).toContain(`CACHE ${font}.luc`)
    expect(log).not.toContain("REBUILT")
    // Read before the text, although no Type 1 font is used.
    expect(log).toContain("/pdftex.map}")
  }
})

test("a run with these fonts stops early", async () => {
  const text = (word: string) =>
    article(
      tex`${heading} ${word} ${small} ${footnote}\newpage
Second.\newpage ${heading} Third. ${footnote}`
    )
  const bench = open({ "main.tex": text("One") })
  await bench.compile()
  await follow(bench, { "main.tex": text("Two") })
  expect(bench.session.stats.stops).toBe(1)
  expect(bench.session.stats.differences).toBe(0)
})

test("runs stop early again after a font's cache could not be loaded", async () => {
  const text = (word: string, note = "") =>
    article(tex`${word}${note}\newpage Second.\newpage Third.`)
  const bench = open({ "main.tex": text("One") })
  await bench.compile()
  const { read } = Texlive.prototype
  let failures = 0
  vi.spyOn(Texlive.prototype, "read").mockImplementation(function (
    this: Texlive,
    path
  ) {
    if (path.endsWith("/lmroman8-regular.luc") && !failures++)
      throw new TexliveError("The server does not answer")
    return read.call(this, path)
  })
  bench.change({ "main.tex": text("Two", footnote) })
  await bench.compile()
  expect(failures).toBe(1)
  expect(bench.viewer.errors).not.toEqual([])
  await follow(bench, { "main.tex": text("Three", footnote) })
  const before = bench.session.stats.stops
  for (const word of ["Four", "Five"])
    await follow(bench, { "main.tex": text(word, footnote) })
  expect(bench.session.stats.stops).toBe(before + 2)
  expect(bench.session.stats.differences).toBe(0)
})

test("is like a clean run after edits that change the fonts", async () => {
  const text = (first: string, second: string) =>
    article(
      tex`Words.

Typed here. ${first}

Then ${second}.`
    )
  const main = { "main.tex": text("", "") }
  const bench = open(main, "main.tex", { isSlow: true })
  await follow(bench)
  for (const [first, second] of [
    ["a", tex`\textit{italic}`],
    [tex`\textit{first}`, tex`\textit{italic}`],
    [tex`\textit{first} {\large Large}`, tex`\textit{italic}`],
    [tex`\textsc{caps} {\large large}`, tex`\textbf{bold}`],
    [tex`{\large large} \textsc{caps}`, tex`\textbf{bold}`],
    ["", ""],
  ] as const)
    await follow(bench, { "main.tex": text(first, second) })
})

/** Calls `onPause` whenever a session waits for the next letter before the end. */
function watchPauses(onPause: () => void) {
  const real = globalThis.setTimeout
  vi.stubGlobal("setTimeout", (run: () => void, ms: number) => {
    if (ms === typing.atEnd) onPause()
    return real(run, ms)
  })
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test("a new page does not wait for the next letter", async () => {
  const text = (count: number) => article("Some words. ".repeat(count) + "End.")
  const bench = open({ "main.tex": text(200) })
  await bench.compile()
  expect(bench.viewer.count).toBe(1)
  // When it waits for the next letter, both pages are there.
  const shown: number[] = []
  watchPauses(() => shown.push(bench.viewer.pages.size))
  await follow(bench, { "main.tex": text(330) })
  expect(shown).toEqual([2])
})

test("a page that only the PDF has does not wait for the next letter", async () => {
  // A list has no operators for text.
  const text = (first: string, second: string) =>
    article(tex`${first}\newpage ${second}\pdfextension literal page{0 Tr}`)
  const bench = open({ "main.tex": text("One.", "Two.") })
  await bench.compile()
  let pauses = 0
  watchPauses(() => pauses++)
  const compile = async (page: number, files: Record<string, string>) => {
    pauses = 0
    bench.change(files)
    await bench.session.compile(
      { revision: 100, viewport: { first: page, last: page } },
      () => false,
      (event) => bench.viewer.take(event)
    )
    expect(bench.viewer.end).toBe("done")
    return pauses
  }
  expect(await compile(1, { "main.tex": text("One.", "Two. A") })).toBe(0)
  // The other page is drawn, so the letter is there before the PDF.
  expect(await compile(0, { "main.tex": text("One. A", "Two. A") })).toBe(1)
  // Now this one needs the PDF for the first time.
  const now = text(tex`One.\pdfextension literal page{0 Tr}`, "Two. A")
  expect(await compile(0, { "main.tex": now })).toBe(0)
  expect(differences(bench.viewer, await bench.clean())).toEqual([])
})

describe("after the document is done", () => {
  /** Edits a file, and returns what the engine did after the end. */
  async function edit(bench: Bench, files: Record<string, string>) {
    const restore = vi.spyOn(Engine.prototype, "restore")
    const step = vi.spyOn(Engine.prototype, "step")
    bench.change(files)
    await bench.compile()
    expect(bench.viewer.end).toBe("done")
    restore.mockClear()
    step.mockClear()
    await new Promise((resolve) => setTimeout(resolve, 200))
    const engine = restore.mock.contexts[0] as Engine | undefined
    return { engine, steps: step.mock.calls.length }
  }
  const text = (word: string, end = "") =>
    article(`First.\n\nTyped ${word}\n\nLast.`) + end

  test("the engine is back at the cursor", async () => {
    const bench = open({ "main.tex": text("") })
    await bench.compile()
    const { engine } = await edit(bench, { "main.tex": text("here") })
    const line = text("").split("\n").indexOf("Typed ") + 1
    expect(engine!.runner.hasDelivered("/doc/main.tex", line - 1)).toBe(true)
    expect(engine!.runner.hasDelivered("/doc/main.tex", line)).toBe(false)
  })

  test("it does not look for a place that the document never reads", async () => {
    const bench = open({ "main.tex": text(""), "other.tex": "One.\n\nTwo." })
    await bench.compile()
    const nothing = { engine: undefined, steps: 0 }
    const other = { "other.tex": "One.\n\nTwo. A" }
    expect(await edit(bench, other)).toEqual(nothing)
    const end = { "main.tex": text("", "\nNotes.\n\nMore.\n") }
    expect(await edit(bench, end)).toEqual(nothing)
  })
})

test("the next letter does not wait for the end of the document", async () => {
  const bench = open({ "main.tex": article("Typed.") })
  await bench.compile()
  const ends: number[] = []
  const { step } = Engine.prototype
  Engine.prototype.step = function (...options) {
    const outcome = step.apply(this, options)
    if (outcome.result.reason === "end") ends.push(1)
    return outcome
  }
  try {
    const { take } = bench.viewer
    bench.viewer.take = (event) => {
      take.call(bench.viewer, event)
      if (event.type === "preview") setTimeout(() => bench.session.cancel(), 30)
    }
    bench.change({ "main.tex": article("Typed. A") })
    await bench.compile()
    bench.viewer.take = take
    expect(bench.viewer.end).toBe("cancelled")
    expect(ends).toHaveLength(0)
    await follow(bench, { "main.tex": article("Typed. Ab") })
    expect(ends).not.toHaveLength(0)
  } finally {
    Engine.prototype.step = step
  }
})

test("a letter interrupts the wait before checking a long suffix", async () => {
  const text = (word: string) =>
    article(`Typed ${word}.\n\n` + "\\newpage Another page.\n".repeat(28))
  const bench = open({ "main.tex": text("A") }, "main.tex", { isSlow: true })
  await bench.compile()
  const real = globalThis.setTimeout
  let waits = 0
  vi.stubGlobal("setTimeout", (run: () => void, ms: number) => {
    if (ms === typing.inBook) {
      waits++
      queueMicrotask(() => bench.session.cancel())
    }
    return real(run, ms)
  })
  bench.change({ "main.tex": text("Ab") })
  await bench.compile()
  expect(waits).toBe(1)
  expect(bench.viewer.end).toBe("cancelled")
  expect(bench.session.stats.checked).toBe(0)
  vi.unstubAllGlobals()
  await follow(bench, { "main.tex": text("Abc") })
  expect(bench.session.stats.checked).toBeGreaterThan(24)
})

test("a long suffix gets the short wait when the view needs the PDF", async () => {
  const text = (word: string) =>
    article(
      tex`Typed ${word}.\pdfextension literal page{0 Tr}` +
        "\n\n" +
        "\\newpage Another page.\n".repeat(28)
    )
  const bench = open({ "main.tex": text("A") })
  await bench.compile()
  const timer = vi.spyOn(globalThis, "setTimeout")
  bench.change({ "main.tex": text("Ab") })
  await bench.session.compile(
    { revision: 100, viewport: { first: 0, last: 0 } },
    () => false,
    (event) => bench.viewer.take(event)
  )
  expect(bench.session.stats.checked).toBeGreaterThan(24)
  const waits = timer.mock.calls.map(([, ms]) => ms)
  expect(waits).toContain(typing.atStop)
  expect(waits).not.toContain(typing.inBook)
  expect(differences(bench.viewer, await bench.clean())).toEqual([])
})

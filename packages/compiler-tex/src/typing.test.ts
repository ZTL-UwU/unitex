import { expect, test, vi } from "vitest"

import { article, follow, open } from "../test/clean-session.ts"
import { Engine } from "./engine.ts"

const tex = String.raw
/** What luaotfload has in its cache. It writes Lua beside what it makes itself. */
const fontCaches = tex`\directlua{
  local folder = "/var/lib/texmf/luatex-cache/generic/fonts/otl"
  for name in lfs.dir(folder) do
    texio.write_nl((name:find("lua$") and "REBUILT " or "CACHE ") .. name)
  end
}`

test("takes the fonts of TeX Live from its cache", async () => {
  const text = (word: string) =>
    article(tex`${word} \textbf{bold} \textit{italic} ${fontCaches}`)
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
    expect(log).toContain("CACHE lmroman10-bold.luc")
    expect(log).not.toContain("REBUILT")
  }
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

test("a new page does not wait for the next letter", async () => {
  const text = (count: number) => article("Some words. ".repeat(count) + "End.")
  const bench = open({ "main.tex": text(200) })
  await bench.compile()
  expect(bench.viewer.count).toBe(1)
  let pauses = 0
  const real = globalThis.setTimeout
  vi.stubGlobal("setTimeout", (run: () => void, ms: number) => {
    // When it waits for the next letter, both pages are there.
    if (ms === 300) {
      pauses++
      expect(bench.viewer.pages.size).toBe(2)
    }
    return real(run, ms)
  })
  try {
    await follow(bench, { "main.tex": text(330) })
  } finally {
    vi.unstubAllGlobals()
  }
  expect(pauses).toBe(1)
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

import { describe, expect } from "vitest"

import { article } from "./setup.ts"
import { done, test } from "./session.ts"

/**
 * Takes for ever, and LuaTeX does not ask for the time meanwhile: LPeg tries both
 * ends for each of the letters.
 */
const stuck =
  "\\directlua{lpeg.P{lpeg.P'a' * lpeg.V(1) * 'b' + lpeg.P'a' * lpeg.V(1) * 'c' + 'a'}:match(string.rep('a', 90))}"

describe("documents that never end or take too much", () => {
  const good = article("Fine.")

  test.concurrent.for([
    "\\loop\\iftrue\\repeat",
    // Only expands macros, and never gets to a command.
    "\\def\\again{\\again}\\again",
  ])("an endless loop ends only the engine: %s", async (loop, { open }) => {
    const bench = await open({ "main.tex": good }, { timeoutMs: 20_000 })
    await bench.compile()
    const { last, messages } = await bench.compile({
      "main.tex": article(`Text.\n\n${loop}`),
    })
    expect(last).toEqual(done(false))
    expect(messages.join()).toContain("after 18 seconds")
    const after = await bench.compile({ "main.tex": good })
    expect(after.last).toEqual(done(true))
  })

  test.concurrent("a pause does not count", async ({ open }) => {
    // Takes 3 seconds.
    const slow =
      "\\AtEndDocument{\\directlua{start = os.clock()}\\loop\\ifnum\\directlua{tex.print(os.clock() - start < 3 and 1 or 0)}=1 \\repeat}"
    const bench = await open({ "main.tex": good }, { timeoutMs: 20_000 })
    await bench.compile()
    setTimeout(() => bench.session.cancel(), 2500)
    const { last } = await bench.compile({ "main.tex": article("Text", slow) })
    expect(last.type).toBe("cancelled")
    await new Promise((resolve) => setTimeout(resolve, 20_000))
    const after = await bench.compile()
    expect(after.messages).toEqual([])
    expect(after.last).toMatchObject({ type: "done", ok: true })
  })

  test.concurrent.for([
    ["in the text", article(`Fine. ${stuck}`)],
    ["at the end", article("Text", `\\AtEndDocument{${stuck}}`)],
  ] as const)(
    "one that nobody can interrupt ends the session: %s",
    async ([, loop], { open }) => {
      const bench = await open({ "main.tex": good }, { timeoutMs: 40_000 })
      await bench.compile()
      const { last } = await bench.compile({ "main.tex": loop })
      expect(last).toMatchObject({ type: "failed", reason: "timeout" })
    }
  )

  test.concurrent(
    "one that wants all the memory ends the engine",
    async ({ open }) => {
      // Quick, so that no limit of time comes first: `rep` copies byte by byte.
      const lua =
        "\\directlua{local t, x = {}, string.rep('x', 1e6) while true do t[\\string#t + 1] = x .. \\string#t end}"
      const bench = await open({ "main.tex": article(lua) })
      const { last, messages } = await bench.compile()
      expect(last).toEqual(done(false))
      expect(messages.join()).toMatch(/memory/)
      const after = await bench.compile({ "main.tex": good })
      expect(after.last).toEqual(done(true))
    }
  )

  test.concurrent("so does one that fills the storage", async ({ open }) => {
    const lua =
      "\\directlua{local f = io.open('big.txt', 'w') local s = string.rep('x', 1e7) for i = 1, 1000 do f:write(s) end}"
    const bench = await open(
      { "main.tex": article(lua) },
      { timeoutMs: 30_000 }
    )
    const { last, messages } = await bench.compile()
    expect(last).toEqual(done(false))
    expect(messages.join()).toContain("writes too much")
    const after = await bench.compile({ "main.tex": good })
    expect(after.last).toEqual(done(true))
  })

  test.concurrent("so do many files", async ({ open }) => {
    const lua = [
      "local s = string.rep('x', 2^26)",
      "for i = 1, 100 do local f = io.open('a' .. i, 'wb') f:write(s) f:close() end",
    ].join(" ")
    const bench = await open({ "main.tex": article(`\\directlua{${lua}}`) })
    const { last, messages } = await bench.compile()
    expect(last).toEqual(done(false))
    expect(messages.join()).toContain("writes too much")
  })

  test.concurrent("a cancel ends the compile at once", async ({ open }) => {
    const loop = "\\AtEndDocument{\\loop\\iftrue\\repeat}"
    const bench = await open({ "main.tex": article("Text", loop) })
    let cancelledAt = Infinity
    setTimeout(() => {
      cancelledAt = performance.now()
      bench.session.cancel()
    }, 3000)
    const { last } = await bench.compile()
    expect(last.type).toBe("cancelled")
    // The loop has a minute.
    expect(performance.now() - cancelledAt).toBeLessThan(5000)
    const after = await bench.compile({ "main.tex": good })
    expect(after.last).toEqual(done(true))
  })
})

describe("a preamble that needs long", () => {
  test.concurrent.for([
    ["when the document opens", false],
    ["when somebody writes it", true],
  ] as const)("is read to its end: %s", async ([, isLater], { open }) => {
    // With a new label, so that more than one layout comes.
    const slow = article(
      "Text\\ref{a}\n\nMore\\label{a}",
      "\\directlua{start = os.clock()}\\loop\\ifnum\\directlua{tex.print(os.clock() - start < 13 and 1 or 0)}=1 \\repeat"
    )
    const bench = await open(
      { "main.tex": isLater ? article("Text") : slow },
      { timeoutMs: 36_000 }
    )
    const { last } = await bench.compile()
    expect(last).toEqual(done(true))
    if (!isLater) return
    const { last: end, previews } = await bench.compile({ "main.tex": slow })
    expect(end).toEqual(done(true))
    expect(previews.length).toBeGreaterThan(0)
  })
})

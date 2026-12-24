import { expect, test } from "./server.ts"

const filler = "Words that fill a line and then another one. ".repeat(40)
const long = (pages: number) =>
  [
    "\\documentclass{article}\\begin{document}",
    ...Array.from({ length: pages }, (_, i) => `Page ${i}. ${filler}\\newpage`),
    "\\end{document}",
  ].join("\n")
const endless =
  "\\documentclass{article}\\begin{document}\\def\\x{\\x}\\x\\end{document}"

test("draws the pages in view, and others when asked", async ({ page }) => {
  const result = await page.evaluate(
    async (files) => {
      const session = await texyonTest.open(files)
      await session.compile({ viewport: { first: 1, last: 2 }, scale: 1.5 })
      const shown = session.shown()
      const drawn = await session.draw([0, 5], 2)
      await session.close()
      return { shown, drawn }
    },
    { "main.tex": long(8) }
  )
  const { pages } = result.shown
  expect(pages).toHaveLength(8)
  for (const [i, { ink, width }] of pages.entries()) {
    if (i === 1 || i === 2) expect(ink).toBeGreaterThan(1000)
    // A4, because TeX Live does not know where the user is.
    expect(width).toBeCloseTo(595.28, 1)
  }
  expect(pages[5]!.ink).toBeNull()
  expect(result.drawn).toMatchObject([
    { page: 0, version: pages[0]!.version, width: 1191 },
    { page: 5, version: pages[5]!.version, width: 1191 },
  ])
  for (const { ink } of result.drawn) expect(ink).toBeGreaterThan(1000)
})

test("stops for newer text in the same worker", async ({ page }) => {
  await page.evaluate(
    async (files) => {
      globalThis.texyonSession = await texyonTest.open(files)
      await texyonSession!.compile({ viewport: { first: 0, last: 0 } })
    },
    { "main.tex": long(150) }
  )
  const workers = page.workers()
  expect(workers).toHaveLength(2)
  const { stopped, next, inkBefore, inkAfter } = await page.evaluate(
    async (files) => {
      const viewport = { first: 0, last: 0 }
      const inkBefore = texyonSession!.shown().pages[0]!.ink
      await texyonSession!.update(files)
      const stopped = await texyonSession!.compile({
        viewport,
        onPreview: () => texyonSession!.cancel(),
      })
      const next = await texyonSession!.compile({ viewport })
      const inkAfter = texyonSession!.shown().pages[0]!.ink
      return { stopped, next, inkBefore, inkAfter }
    },
    { "main.tex": long(150).replaceAll("Words", "Changed words") }
  )
  expect(stopped.last.type).toBe("cancelled")
  expect(next.last).toMatchObject({ type: "done", ok: true })
  expect(inkAfter).toBeGreaterThan(inkBefore!)
  expect(page.workers()).toEqual(workers)
})

test("ends a document that never does", async ({ page }) => {
  const result = await page.evaluate(
    async (files) => {
      const session = await texyonTest.open(files, { timeoutMs: 4000 })
      const start = performance.now()
      const { last } = await session.compile()
      return { last, ms: performance.now() - start }
    },
    { "main.tex": endless }
  )
  expect(result.last).toMatchObject({ type: "failed", reason: "timeout" })
  expect(result.ms).toBeLessThan(6000)
  await expect.poll(() => page.workers().length).toBe(0)
})

test("closes while a document never ends", async ({ page }) => {
  const last = await page.evaluate(
    async (files) => {
      const session = await texyonTest.open(files)
      const build = session.compile()
      await new Promise((resolve) => setTimeout(resolve, 500))
      await session.close()
      return (await build).last
    },
    { "main.tex": endless }
  )
  expect(last.type).toBe("cancelled")
  await expect.poll(() => page.workers().length).toBe(0)
})

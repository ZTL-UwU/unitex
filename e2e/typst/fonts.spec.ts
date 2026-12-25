import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "./server.ts"

const cjkFont = readFileSync(join(import.meta.dirname, "cjk-subset.ttc"))
type Files = Record<string, string | { base64: string }>
const base64 = (path: string) => ({
  base64: readFileSync(join(import.meta.dirname, path)).toString("base64"),
})
const thai = base64("../../packages/compiler-typst/test/fonts/thai.ttf")
const thaiChanged = base64(
  "../../packages/compiler-typst/test/fonts/thai-changed.ttf"
)
const options = { cjkFontUrls: ["/fonts/cjk.ttc"] }
const chinese = '#set text(font: "Noto Sans CJK SC")\n中文'

test("the CJK font loads once, and only for text that needs it", async ({
  page,
}) => {
  let requests = 0
  await page.route("**/fonts/cjk.ttc", (route) => {
    requests++
    return route.fulfill({ body: cjkFont })
  })
  const build = (text: string) =>
    page.evaluate(
      async ({ text, options }) => {
        const driver = (globalThis.keptDriver ??=
          typstTest.createDriver(options))
        const session = await typstTest.open({ "main.typ": "Latin" }, driver)
        await session.compile()
        await session.update({ "main.typ": text })
        const { items, previews } = await session.compile()
        const pages = await session.draw()
        await session.compile()
        return { items, previews, ink: pages[0]!.ink }
      },
      { text, options }
    )
  await build("Latin, عربي, ไทย and ελληνικά")
  expect(requests).toBe(0)
  const { items, previews, ink } = await build(chinese)
  expect(items).toEqual([])
  // The viewer did not see the build without the font.
  expect(previews).toMatchObject([{ full: true }])
  expect(ink).toBeGreaterThan(20)
  await build(chinese)
  expect(requests).toBe(1)
})

test("says so if the CJK font cannot be loaded", async ({ page }) => {
  await page.route("**/fonts/cjk.ttc", (route) => route.abort())
  const { last, items } = await page.evaluate(
    async ({ chinese, options }) => {
      const session = await typstTest.open({ "main.typ": chinese }, options)
      return session.compile()
    },
    { chinese, options }
  )
  expect(last).toMatchObject({ type: "done", ok: false })
  expect(items).toMatchObject([
    // Typst's own.
    {
      severity: "warning",
      message: expect.stringContaining("unknown font family"),
      range: { line: 1 },
    },
    {
      severity: "error",
      message: expect.stringContaining(
        "Could not download the font for Chinese, Japanese and Korean"
      ),
      file: { in: "project", path: "main.typ" },
      range: { line: 2, column: 1 },
      missing: { kind: "font", name: "Noto Sans CJK" },
    },
  ])
})

test("warns if there is no CJK font", async ({ page }) => {
  const { last, items } = await page.evaluate(async (chinese) => {
    const session = await typstTest.open({ "main.typ": chinese })
    return session.compile()
  }, chinese)
  expect(last).toMatchObject({ type: "done", ok: true })
  expect(items).toMatchObject([
    { message: expect.stringContaining("unknown font family") },
    {
      severity: "warning",
      message: expect.stringContaining("Add a font file for Chinese"),
      range: { line: 2 },
      missing: { kind: "font" },
    },
  ])
})

test("a project with its own CJK font needs no other", async ({ page }) => {
  let requests = 0
  await page.route("**/fonts/cjk.ttc", (route) => {
    requests++
    return route.abort()
  })
  const items = await page.evaluate(
    async ({ files, options }) => {
      const session = await typstTest.open(files, options)
      return (await session.compile()).items
    },
    {
      files: { "main.typ": "中文", "own.ttc": base64("cjk-subset.ttc") },
      options,
    }
  )
  expect(items).toEqual([])
  expect(requests).toBe(0)
})

test("previews are right after every change of the project's fonts", async ({
  page,
}) => {
  const steps = await page.evaluate(
    async ({ start, edits }) => {
      // Only the built-in fonts and compiler module are shared between workers.
      const driver = typstTest.createDriver()
      const changes = await typstTest.open(start, driver)
      const steps = []
      const now = { ...start }
      for (const { files, removed } of [{ files: {} }, ...edits]) {
        await changes.update(files, removed)
        const build = await changes.compile()
        Object.assign(now, files)
        for (const path of removed ?? []) delete now[path]
        // One that knows nothing of the fonts before.
        const fresh = await typstTest.open(now, driver)
        await fresh.compile()
        steps.push({
          warnings: build.items.map(({ message }) => message.slice(0, 12)),
          full: build.previews.map(({ full }) => full),
          pages: await changes.draw(),
          expected: await fresh.draw(),
        })
        await fresh.close()
      }
      return steps
    },
    {
      start: { "main.typ": "Thai: กขค\n#pagebreak()\nLatin" },
      edits: [
        { files: { "fonts/a.ttf": thai } },
        { files: { "fonts/a.ttf": thaiChanged } },
        { files: { "main.typ": "Thai: ค\n#pagebreak()\nLatin" } },
        { files: { "b.TTF": thai }, removed: ["fonts/a.ttf"] },
        { files: { "b.TTF": { base64: thai.base64.slice(0, 800) } } },
        { files: { "b.TTF": thai } },
        { files: {}, removed: ["b.TTF"] },
      ],
    } as {
      start: Files
      edits: { files: Files; removed?: string[] }[]
    }
  )
  expect(steps.map(({ warnings }) => warnings)).toEqual([
    ["No font has "],
    [],
    [],
    [],
    [],
    ["cannot use b", "No font has "],
    [],
    ["No font has "],
  ])
  for (const [i, { full, pages, expected }] of steps.entries()) {
    expect(full).toEqual([i === 0])
    expect(pages, `step ${i}`).toEqual(expected)
    expect(pages[1]).toEqual(steps[0]!.pages[1])
  }
  const thaiPages = steps.map(({ pages }) => pages[0]!.hash)
  expect(new Set(thaiPages.slice(0, 4)).size).toBe(4)
  // The changed font has the same shape for this character.
  expect(thaiPages[4]).toBe(thaiPages[3])
  expect(thaiPages[6]).toBe(thaiPages[4])
  expect(thaiPages[7]).toBe(thaiPages[5])
})

test("starts again after its own files could not be loaded", async ({
  page,
}) => {
  await page.route("**/*.otf", (route) => route.abort())
  const open = () =>
    page.evaluate(async () => {
      const driver = (globalThis.keptDriver ??= typstTest.createDriver())
      try {
        const session = await typstTest.open({ "main.typ": "Hello" }, driver)
        return (await session.compile()).last
      } catch (error) {
        return (error as { data: unknown }).data
      }
    })
  expect(await open()).toMatchObject({
    reason: "crash",
    detail: expect.stringContaining("Typst could not be loaded"),
  })
  await page.unroute("**/*.otf")
  expect(await open()).toMatchObject({ type: "done", ok: true })
})

test("starts from a server that does not know what WebAssembly is", async ({
  page,
}) => {
  await page.route("**/*.wasm", async (route) => {
    const response = await route.fetch()
    const headers = {
      ...response.headers(),
      "content-type": "application/octet-stream",
    }
    await route.fulfill({ response, headers })
  })
  // The renderer of the test page would only warn about it.
  const last = await page.evaluate(async () => {
    const session = await typstTest.open({ "main.typ": "Hello" })
    return (await session.compile()).last
  })
  expect(last).toMatchObject({ type: "done", ok: true })
})

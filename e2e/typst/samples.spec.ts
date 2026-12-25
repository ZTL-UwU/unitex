import { readFileSync } from "node:fs"
import { join } from "node:path"

import { sampleFiles, typstSamples } from "./projects.ts"
import { expect, test } from "./server.ts"

const cjkFont = readFileSync(join(import.meta.dirname, "cjk-subset.ttc"))

test("builds every Typst sample", async ({ page }) => {
  expect(typstSamples.length).toBeGreaterThanOrEqual(11)
  await page.route("**/fonts/cjk.ttc", (route) =>
    route.fulfill({ body: cjkFont })
  )
  // Keep the compiler module and fonts. Each project still gets a new worker.
  await page.evaluate(() => {
    globalThis.keptDriver = typstTest.createDriver({
      cjkFontUrls: ["/fonts/cjk.ttc"],
    })
  })
  for (const sample of typstSamples) {
    await test.step(sample.id, async () => {
      const { build, pages } = await page.evaluate(async (files) => {
        const session = await typstTest.open(files, keptDriver!)
        const build = await session.compile()
        const pages = await session.draw()
        await session.close()
        return { build, pages }
      }, sampleFiles(sample.folder))

      const ok = sample.expect === "ok"
      expect(build.last).toEqual({ type: "done", revision: 0, ok })
      expect(pages).toHaveLength(sample.pages ?? 0)
      for (const { ink } of pages) expect(ink).toBeGreaterThan(200)
      expect(build.items).toHaveLength(sample.diagnostics.length)
      for (const [i, expected] of sample.diagnostics.entries()) {
        const { severity, message, path, line } = expected
        expect(build.items[i]).toMatchObject({
          severity,
          message: expect.stringContaining(message),
          file: { in: "project", path },
          range: { line },
        })
      }
    })
  }
})

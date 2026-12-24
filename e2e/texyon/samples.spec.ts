import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

import manifest from "../../samples/manifest.json" with { type: "json" }
import { expect, test } from "./server.ts"

/**
 * packages/compiler-texyon/test/samples.test.ts explains these, and checks the
 * diagnostics.
 */
const fails = ["latex-cjk", "latex-engine-lualatex"]
const pageCounts: Record<string, number> = {
  "latex-index": 1,
  "latex-error-missing-input": 0,
}

function filesOf(name: string) {
  const folder = join(import.meta.dirname, "../../samples", name)
  const files: Record<string, string | { base64: string }> = {}
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const data = readFileSync(path)
    const text = data.toString()
    const isText = !text.includes("\0") && Buffer.from(text).equals(data)
    files[relative(folder, path)] = isText
      ? text
      : { base64: data.toString("base64") }
  }
  return files
}

test("builds every LaTeX sample", async ({ page, pageErrors }) => {
  test.setTimeout(120_000)
  const samples = manifest.samples.filter(
    ({ requirement }) => requirement.language === "latex"
  )
  for (const { id, folder, requirement, expect: outcome, pages } of samples) {
    await test.step(id, async () => {
      const { last, shown } = await page.evaluate(
        async ({ files, main }) => {
          const session = await texyonTest.open(files, { main })
          const { last } = await session.compile()
          const shown = session.shown()
          await session.close()
          return { last, shown }
        },
        { files: filesOf(folder), main: requirement.main }
      )
      const ok = outcome === "ok" && !fails.includes(id)
      expect.soft(last, id).toMatchObject({ type: "done", ok })
      const count = pageCounts[id] ?? pages ?? 1
      expect.soft(shown.pages, id).toHaveLength(count)
      const hasImage = id === "latex-error-missing-image"
      expect.soft(shown.incomplete, id).toBe(hasImage)
      for (const { ink } of hasImage ? [] : shown.pages) {
        expect.soft(ink, id).toBeGreaterThan(20)
      }
    })
  }
  expect(pageErrors).toEqual([])
})

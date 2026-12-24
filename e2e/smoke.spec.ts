import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { expect, test } from "./fixtures.ts"

test("the production build loads without outside requests", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })

  await page.goto("/", { waitUntil: "networkidle" })

  await expect(page.getByRole("heading", { name: "unitex" })).toBeVisible()
  const interLoaded = await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].some(
      (font) => font.family.includes("Inter") && font.status === "loaded"
    )
  })
  expect(interLoaded, "Inter is served by the app").toBe(true)
  expect(errors).toEqual([])
})

test("the sample page is not in the production build", () => {
  const dist = resolve(import.meta.dirname, "../apps/web/dist")
  const files = readdirSync(dist, { recursive: true, encoding: "utf8" })
  expect(files).toContain("index.html")
  expect(files).not.toContain("sample.html")
  const scripts = files.filter((file) => file.endsWith(".js"))
  expect(scripts.length).toBeGreaterThan(0)
  for (const file of scripts) {
    const code = readFileSync(join(dist, file), "utf8")
    expect(code, file).not.toContain("Tidal mixing")
  }
})

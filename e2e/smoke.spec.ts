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

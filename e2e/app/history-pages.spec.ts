import type { Page } from "@playwright/test"

import { findProblems } from "../accessibility.ts"
import {
  lookAtBrokenPages,
  lookAtPages,
  marks,
  openHistory,
  paper,
  version,
  writePaper,
} from "../history-paper.ts"
import { nameVersion } from "../history.ts"
import { drawing, goTo, isBuilt, replaceAll, sheet, useEngines } from "./app.ts"
import { expect, test } from "./server.ts"

// These run the real engines.
test.describe.configure({ mode: "parallel" })
test.beforeEach(async ({ page }) => {
  test.slow()
  await useEngines(page, "real")
  await page.goto("/")
})

/** The live preview is there again, and follows what someone types. */
async function expectLive(page: Page) {
  await isBuilt(page, { timeout: 40_000 })
  const number = page.getByRole("textbox", { name: "Page number" })
  // Where the reader was before.
  await expect(number).toHaveValue("1")
  const pixels = () =>
    drawing(page).evaluate((element) =>
      (element as HTMLCanvasElement).toDataURL()
    )
  const before = await pixels()
  await goTo(page, "harbours during one winter.")
  await page.keyboard.type(" It was cold.")
  await expect.poll(pixels, { timeout: 40_000 }).not.toBe(before)
  await isBuilt(page, { timeout: 40_000 })
}

const back = (page: Page) =>
  page.getByRole("button", { name: "Back to editor" }).click()

for (const language of ["LaTeX", "Typst"] as const) {
  test(`shows the pages of older ${language}, and leaves the live preview as it was`, async ({
    page,
  }) => {
    await writePaper(page, language)
    await isBuilt(page, { timeout: 40_000 })
    await page.getByRole("textbox", { name: "Page number" }).fill("1")
    await page.keyboard.press("Enter")
    await lookAtPages(page)
    expect(await findProblems(page)).toEqual([])

    await back(page)
    await expectLive(page)
  })

  test(`says that a state of ${language} does not build, and shows the nearest`, async ({
    page,
  }) => {
    await writePaper(page, language)
    await lookAtBrokenPages(page, language)
    expect(await findProblems(page)).toEqual([])
  })
}

test("ends with the pages of the version that was chosen last", async ({
  page,
}) => {
  await writePaper(page, "LaTeX")
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    const text = paper("LaTeX", 1).replace("twelve", name)
    await replaceAll(page, text)
    await nameVersion(page, name)
  }
  await replaceAll(page, paper("LaTeX", 2))
  await openHistory(page)
  await version(page, "Alpha").click()
  await page.keyboard.press("b")
  for (const name of ["First draft", "Gamma", "Alpha", "Beta"])
    await version(page, name).click()
  await expect(marks(page, "removed", true)).toBeVisible({ timeout: 40_000 })
  await expect(sheet(page, 1)).toContainText("in Beta harbours")
  // Those before are still there, or quickly again.
  await version(page, "Alpha").click()
  await expect(sheet(page, 1)).toContainText("in Alpha harbours")
})

test("remembers the view, and has one side at a time on a phone", async ({
  page,
}) => {
  await writePaper(page, "Typst")
  await openHistory(page)
  await version(page, "First draft").click()
  const view = (name: string) => page.getByRole("button", { name, exact: true })
  await expect(view("Both")).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("1")
  await expect(sheet(page, 1)).toHaveCount(0)
  await back(page)
  await openHistory(page)
  await version(page, "First draft").click()
  await expect(view("Source")).toHaveAttribute("aria-pressed", "true")

  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" })
  await view("Pages").click()
  await expect(marks(page, "added", true)).toBeVisible({ timeout: 40_000 })
  await view("Before").click()
  await expect(marks(page, "removed", true)).toBeVisible({ timeout: 40_000 })
  expect(await findProblems(page)).toEqual([])
})

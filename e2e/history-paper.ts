import { expect, test, type Locator, type Page } from "@playwright/test"

import { fillNewProject, replaceAll, waitForEditor } from "./app/app.ts"
import { nameVersion } from "./history.ts"

export type Language = "LaTeX" | "Typst"

const filler = (from: number, to: number) =>
  Array.from(
    { length: to - from + 1 },
    (_, i) =>
      `Observation ${from + i} was made at a quiet station north of the harbour. ` +
      "Its gauge was read twice a day, once at low and once at high water. " +
      "Both readers wrote down what they saw before they compared their notes."
  )

/**
 * A paper of some pages. The second version has a paragraph that is new, one
 * that is gone, and one with other words. The third does not build.
 */
export function paper(language: Language, version: 1 | 2 | 3) {
  const isLatex = language === "LaTeX"
  const heading = (name: string) =>
    isLatex ? `\\section{${name}}` : `= ${name}`
  const parts = [
    heading("Harbour levels"),
    version === 1
      ? "We measured the water in twelve harbours during one winter."
      : "We measured the water in fourteen harbours during one winter.",
    ...filler(1, 12),
    heading("Methods"),
    ...(version === 1
      ? ["Broken gauges were left out of every table without a remark."]
      : []),
    ...filler(13, 24),
    heading("Results"),
    ...(version === 1
      ? []
      : ["Storms explain nearly all of the difference between neighbours."]),
    ...filler(25, 36),
    ...(version === 3
      ? [isLatex ? "\\undefinedthing" : "#undefinedthing"]
      : []),
  ]
  return isLatex
    ? `\\documentclass{article}\n\\begin{document}\n${parts.join("\n\n")}\n\\end{document}\n`
    : `${parts.join("\n\n")}\n`
}

/** Leaves a project with the first version named "First draft", and the second. */
export async function writePaper(page: Page, language: Language) {
  await fillNewProject(page, "Paper", language)
  await waitForEditor(page)
  await replaceAll(page, paper(language, 1))
  await nameVersion(page, "First draft")
  await replaceAll(page, paper(language, 2))
}

/** The marks on the pages in view, by what they say. */
export const marks = (page: Page, kind: "added" | "removed", active = false) =>
  page.locator(
    `.preview-changes [data-kind=${kind}]${active ? "[data-active]" : ""}`
  )

/** What scrolls the pages. */
export const scrollerOf = (page: Page | Locator) =>
  page.getByRole("group", { name: "Pages", exact: true })

export const openHistory = (page: Page) =>
  page.keyboard.press("ControlOrMeta+Shift+h")
export const version = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}`) })

const source = (page: Page) => page.locator("[data-source]")
const topOf = (element: Locator) =>
  element.evaluate((element) => element.scrollTop)

/** Opens the history of `writePaper`, and goes through its pages. */
export async function lookAtPages(page: Page) {
  await openHistory(page)
  await version(page, "First draft").click()
  const expectChosen = (text: string) =>
    expect(async () => {
      const chosen = source(page).locator("[data-bar][data-active]")
      const id = await chosen.getAttribute("data-change")
      await expect(
        source(page)
          .locator(`[data-index][data-change="${id}"]`, { hasText: text })
          .first()
      ).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 15_000 })

  await test.step("both states have their marks", async () => {
    await expect(marks(page, "added", true)).toBeVisible({ timeout: 40_000 })
    await expect(marks(page, "removed")).toHaveCount(0)
    await page.keyboard.press("b")
    await expect(marks(page, "removed", true)).toBeVisible({ timeout: 40_000 })
    await expect(marks(page, "added")).toHaveCount(0)
  })

  await test.step("a mark leads to its change, and a change to its mark", async () => {
    await expectChosen("harbours during one winter")
    // The page below gets the click, because its text can be selected.
    await marks(page, "removed").nth(1).click({ force: true })
    await expectChosen("Broken gauges")
    await expect(marks(page, "removed", true)).toHaveCount(1)
    await page.keyboard.press("b")
    await page.getByRole("button", { name: "Next change" }).click()
    await expectChosen("Storms explain")
    await expect(marks(page, "added", true)).toBeInViewport()
  })

  await test.step("source and pages scroll together", async () => {
    const pages = scrollerOf(page)
    const lines = source(page)
    const wheel = async (over: Locator, by: number) => {
      const box = (await over.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, by)
    }
    await wheel(pages, -10_000)
    await expect.poll(() => topOf(pages)).toBe(0)
    await expect.poll(() => topOf(lines)).toBeLessThan(100)
    const start = await topOf(lines)
    await wheel(lines, 300)
    await expect.poll(() => topOf(pages)).toBeGreaterThan(200)
    // What follows does not push back.
    const places = async () => [await topOf(lines), await topOf(pages)]
    let last = await places()
    await expect(async () => {
      const before = last
      last = await places()
      expect(last).toEqual(before)
    }).toPass({ intervals: [300] })
    expect(last[0]).toBeCloseTo(start + 300, -1)
  })

  await test.step("the pages of both are side by side", async () => {
    await page.keyboard.press("3")
    for (const name of ["First draft", "Now"]) {
      const half = page.getByRole("group", { name, exact: true })
      await expect(scrollerOf(half)).toBeVisible()
      await expect(
        half.getByRole("group", { name: /^Page / }).first()
      ).toBeInViewport()
    }
  })
}

/** Names a state that does not build, and shows it. */
export async function lookAtBrokenPages(page: Page, language: Language) {
  await nameVersion(page, "Second draft")
  const broken = paper(language, 3)
  await replaceAll(
    page,
    // An error in LaTeX leaves pages, but not without a class.
    language === "LaTeX" ? broken.replace("{article}", "{not-there}") : broken
  )
  await nameVersion(page, "Broken")
  await replaceAll(page, paper(language, 1))
  await openHistory(page)
  await version(page, "Broken").click()
  await page.keyboard.press("2")
  await page.keyboard.press("b")
  await expect(
    page.getByText("These are the pages of “Second draft”")
  ).toBeVisible({ timeout: 40_000 })
  await expect(page.getByText("“Broken” does not build.")).toBeVisible()
  await expect(
    page.getByText(language === "LaTeX" ? "not-there.cls" : "unknown variable")
  ).toBeVisible()
  await expect(
    page.getByRole("group", { name: "Page 1", exact: true })
  ).toBeVisible()
  // They are of another state, so they have no marks.
  await expect(page.locator(".preview-changes [data-kind]")).toHaveCount(0)

  // They go along with the pages of the other side.
  await page.keyboard.press("3")
  const [old, now] = ["Broken", "Now"].map((name) =>
    scrollerOf(page.getByRole("group", { name, exact: true }))
  )
  await now!.hover()
  await page.mouse.wheel(0, 700)
  await expect.poll(() => topOf(now!)).toBeGreaterThan(400)
  await expect
    .poll(async () => Math.abs((await topOf(old!)) - (await topOf(now!))))
    .toBeLessThan(20)
}

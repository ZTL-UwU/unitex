import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"

import { expect, test } from "./sample.ts"

async function findProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    // Lies invisible over the page that PDF.js draws.
    .exclude(".preview-text")
    // Splitters lie between the landmarks, and menus open outside of them.
    .disableRules("region")
    .analyze()
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html }) => `${id}: ${html.slice(0, 200)}`)
  )
}

test("the theme switches and is remembered", async ({ page, openSample }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await openSample("main")
  const root = page.locator("html")
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const choose = async (theme: string) => {
    await page.getByRole("button", { name: /^Theme/ }).click()
    await page.getByRole("menuitemradio", { name: theme }).click()
  }

  await expect(root).toHaveClass("dark")
  const dark = await background()
  await choose("Light")
  await expect(root).toHaveClass("light")
  expect(await background()).not.toBe(dark)
  await page.reload()
  await expect(root).toHaveClass("light")

  await choose("System")
  await expect(root).toHaveClass("dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(root).toHaveClass("light")
})

test("reduced motion stops the spinner", async ({ page, openSample }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await openSample("first-preview")
  const running = await page.evaluate(
    () =>
      document
        .getAnimations()
        // Others follow scrolling, such as the faded ends of the tabs.
        .filter(({ timeline }) => timeline instanceof DocumentTimeline)
        .filter(({ playState }) => playState === "running").length
  )
  expect(running).toBe(0)
})

const states = [
  "no-project",
  "main",
  "empty-project",
  "no-file-open",
  "first-preview",
  "document-errors",
  "engine-failed",
  "engine-failed-with-preview",
  "missing-package",
  "missing-several",
  "missing-toolchain",
  "no-exact-engine",
  "offline",
  "reconnecting",
  "crowded",
  "typst",
  "incomplete",
  "preview-stopped",
  "main&preview=svg",
  "main&preview=pdf",
  "diff",
  "colours",
]
/** Those whose open file has a heading, which is bold. */
const editorStates = new Set(["main", "document-errors", "typst", "diff"])
for (const theme of ["light", "dark"] as const) {
  test(`every state is accessible in ${theme} mode`, async ({
    page,
    openSample,
  }) => {
    test.slow()
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    for (const state of states) {
      await openSample(state)
      if (editorStates.has(state)) {
        // The colours arrive last.
        await expect(page.locator(".view-line .mtkb").first()).toBeVisible()
      }
      expect.soft(await findProblems(page), state).toEqual([])
    }
  })
}

test("menus and the narrow window are accessible", async ({
  page,
  openSample,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await openSample("no-exact-engine")
  const check = async (what: string) => {
    expect.soft(await findProblems(page), what).toEqual([])
  }
  await page.getByRole("button", { name: /^Engine/ }).click()
  await expect(page.getByRole("menu")).toBeVisible()
  await check("engine menu")
  await page.keyboard.press("Escape")

  await page.setViewportSize({ width: 390, height: 800 })
  await check("narrow")
  await page.getByRole("button", { name: "Show files" }).click()
  await expect(page.getByRole("tree")).toBeVisible()
  await check("files over the editor")
})

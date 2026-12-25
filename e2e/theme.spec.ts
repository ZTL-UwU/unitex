import { findProblems } from "./accessibility.ts"
import { fromMenu } from "./menus.ts"
import { expect, test } from "./sample.ts"

test("the theme switches and is remembered", async ({ page, openSample }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await openSample("main")
  const root = page.locator("html")
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  await expect(root).toHaveClass("dark")
  const dark = await background()
  await fromMenu(page, "View", "Light")
  await expect(root).toHaveClass("light")
  expect(await background()).not.toBe(dark)
  await page.reload()
  await expect(root).toHaveClass("light")

  await fromMenu(page, "View", "System")
  await expect(root).toHaveClass("dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(root).toHaveClass("light")
})

test("reduced motion stops the spinner", async ({ page, openSample }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await openSample("first-preview")
  const running = () =>
    page.evaluate(
      () =>
        document
          .getAnimations()
          // Others follow scrolling, such as the faded ends of the tabs.
          .filter(({ timeline }) => timeline instanceof DocumentTimeline)
          .filter(({ playState }) => playState === "running").length
    )
  // Those that are cut short can still be there for one frame.
  await expect.poll(running).toBe(0)
})

const states = [
  "no-project",
  "main",
  "empty-project",
  "no-file-open",
  "first-preview",
  "document-errors",
  "engine-failed",
  "missing-package",
  "no-exact-engine",
  "offline",
  "crowded",
  "typst",
  "incomplete",
  "diff",
  "colours",
  "no-compiler",
  "computer-settings",
  "texyon-refused",
]
/** contrast.test.ts checks the colours, so these only stand for all of them. */
const darkStates = ["main", "document-errors", "crowded", "colours"]
/** Those whose open file has a heading, which is bold. */
const editorStates = new Set(["main", "document-errors", "typst", "diff"])
for (const [theme, some] of [
  ["light", states],
  ["dark", darkStates],
] as const) {
  test(`states are accessible in ${theme} mode`, async ({
    page,
    openSample,
  }) => {
    test.slow()
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    for (const state of some) {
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
  await page.getByRole("menuitem", { name: "View" }).click()
  await expect(page.getByRole("menuitemradio").first()).toBeVisible()
  await check("menu bar")
  await page.keyboard.press("Escape")

  await page.setViewportSize({ width: 390, height: 800 })
  await check("narrow")
  await page.getByRole("button", { name: "Show files" }).click()
  await expect(page.getByRole("tree")).toBeVisible()
  await check("files over the editor")
})

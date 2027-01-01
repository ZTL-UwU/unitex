import type { Page } from "@playwright/test"

import {
  createProject,
  download,
  drawing,
  editor,
  goTo,
  isBuilt,
  problemCount,
  replaceAll,
  sheet,
  useEngines,
  waitForEditor,
} from "./app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

// Everything here runs the real unitex TeX, on the files of TeX Live in
// packages/compiler-tex/test/texlive.
test.beforeEach(({ page }) => useEngines(page, "real"))

/** The name that packages/compiler-tex/src/pinned.ts has. */
const formatHash =
  "30d81ffc367e4cf43d520f7b69f727cc5c4afc888fe415837808ce27ebfa5eec"
const format = `**/api/v1/texlive/${formatHash}`

const engine = (page: Page, name: string) =>
  page.getByRole("banner").getByRole("button", { name })
const choice = (page: Page) =>
  page.getByRole("menuitemradio", { name: "unitex TeX" })

const twoPages = `\\documentclass{article}
\\begin{document}
First words.
\\newpage
Second words.
\\end{document}
`

async function openTwoPages(page: Page) {
  await createProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  await replaceAll(page, twoPages)
  await expect(engine(page, "Engine realtime-tex Exact")).toBeVisible()
  await isBuilt(page, { timeout: 60_000 })
}

/** The workers of the LaTeX engines that run. */
const running = (page: Page) =>
  page
    .workers()
    .flatMap((worker) => /\/(\w*tex\w*)-worker-/.exec(worker.url())?.[1] ?? [])

test("is there to choose, and does all that the others do", async ({
  page,
}) => {
  test.slow()
  const loaded: string[] = []
  page.context().on("request", (request) => loaded.push(request.url()))
  const ofEngine = /\/luatex-[\w-]+\.wasm$|\/tex-worker-[\w-]+\.js$/
  await openTwoPages(page)
  // Whoever does not choose it does not load it.
  expect(loaded.filter((url) => ofEngine.test(url))).toEqual([])

  await test.step("takes the place of the engine before", async () => {
    await engine(page, "Engine realtime-tex").click()
    await choice(page).click()
    await expect(engine(page, "Engine unitex TeX Exact")).toBeVisible()
    await isBuilt(page, { timeout: 60_000 })
    await expect(page.getByText("No problems")).toBeVisible()
    await expect(page.getByText("of 2", { exact: true })).toBeAttached()
    await expect(sheet(page, 1)).toContainText("First words.")
    expect(running(page)).toEqual(["tex"])
  })

  await test.step("typing changes the page", async () => {
    await goTo(page, "First words")
    await page.keyboard.type(" And more")
    await expect(sheet(page, 1)).toContainText("And more")
    await isBuilt(page, { timeout: 30_000 })
  })

  await test.step("an error is where it is, and goes", async () => {
    await page.keyboard.press("Enter")
    await page.keyboard.insertText("\\nonsense")
    await expect(problemCount(page, /error/)).toBeVisible({ timeout: 30_000 })
    await expect(editor(page).locator(".squiggly-error")).toBeVisible()
    await page.keyboard.press("Shift+Home")
    await page.keyboard.press("Delete")
    await expect(page.getByText("No problems")).toBeVisible()
    await isBuilt(page, { timeout: 30_000 })
  })

  await test.step("jumps to the page", async () => {
    await goTo(page, "Second words")
    await page.keyboard.press("Alt+Enter")
    await expect(drawing(page, 2)).toBeInViewport()
  })

  await test.step("keeps a PDF without another engine", async () => {
    const pdf = await download(page, () =>
      fromMenu(page, "File", "Download PDF")
    )
    expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-")
    expect(pdf.content.includes("LuaTeX")).toBe(true)
    expect(running(page)).toEqual(["tex"])
  })

  await test.step("stays chosen", async () => {
    await page.reload()
    await expect(engine(page, "Engine unitex TeX Exact")).toBeVisible()
    await expect(sheet(page, 1)).toContainText("And more", { timeout: 60_000 })
    expect(running(page)).toEqual(["tex"])
  })
})

test("nobody waits for its format who uses another engine", async ({
  page,
}) => {
  const asked: string[] = []
  page.context().on("request", (request) => asked.push(request.url()))
  // No answer at all, so whoever waits for it waits for ever.
  await page.route(format, () => {})
  await openTwoPages(page)
  await page.reload()
  await expect(sheet(page, 1)).toContainText("First words.", {
    timeout: 60_000,
  })
  await engine(page, "Engine realtime-tex").click()
  await expect(choice(page)).toBeEnabled()
  await page.getByRole("menuitemradio", { name: "Texyon" }).click()
  await expect(engine(page, "Engine Texyon")).toBeVisible()
  await isBuilt(page, { timeout: 60_000 })
  expect(asked.filter((url) => url.endsWith(formatHash))).toEqual([])
})

test.describe("without its format on the server", () => {
  test.use({ allowedErrors: [/404/] })
  test("says so when it is chosen, and another engine works", async ({
    page,
  }) => {
    let asked = 0
    let isThere = false
    await page.route(format, (route) => {
      asked++
      return isThere ? route.continue() : route.fulfill({ status: 404 })
    })
    await openTwoPages(page)
    expect(asked).toBe(0)
    await engine(page, "Engine realtime-tex").click()
    await choice(page).click()
    const message = page.getByText("Its LaTeX format is not on the server")
    await expect(message).toBeVisible({ timeout: 30_000 })
    // The menu asks once more.
    await expect(async () => {
      const before = asked
      await page.waitForTimeout(500)
      expect(asked).toBe(before)
    }).toPass()
    const before = asked

    // It does not try by itself.
    await goTo(page, "First words")
    await page.keyboard.type(" And more")
    await page.waitForTimeout(1000)
    expect(asked).toBe(before)
    await engine(page, "Engine unitex TeX").click()
    await expect(choice(page)).toBeDisabled()
    await expect(choice(page)).toContainText(
      "Its LaTeX format is not on the server"
    )
    await page.keyboard.press("Escape")

    // After a visit that begins with it, too.
    await page.reload()
    await expect(message).toBeVisible({ timeout: 30_000 })
    await page.getByRole("button", { name: /^Use / }).click()
    await expect(message).toBeHidden()
    await expect(engine(page, "Engine unitex TeX")).toBeHidden()
    await isBuilt(page, { timeout: 60_000 })
    await expect(sheet(page, 1)).toContainText("And more")
    await expect(page.getByText("No problems")).toBeVisible()

    // Someone uploads it. The next choice finds it, without a new visit.
    isThere = true
    await engine(page, "Engine").click()
    await page.getByRole("menuitemradio", { name: "realtime-tex" }).click()
    await expect(engine(page, "Engine realtime-tex")).toBeVisible()
    await isBuilt(page, { timeout: 60_000 })
    await engine(page, "Engine realtime-tex").click()
    await choice(page).click()
    await expect(engine(page, "Engine unitex TeX Exact")).toBeVisible()
    await isBuilt(page, { timeout: 60_000 })
    await expect(sheet(page, 1)).toContainText("And more")
    expect(running(page)).toEqual(["tex"])
  })
})

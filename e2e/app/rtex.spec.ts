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

// Everything here runs the real realtime-tex, on the files of TeX Live in
// packages/compiler-rtex/test/texlive.
test.beforeEach(({ page }) => useEngines(page, "real"))

const manifest =
  "**/api/v1/texlive/a9a4b3aa3f1807ba0c905cd68ff61432ac73ceb9cbb7d00fedbaa7be4d4c7c80"

const engine = (page: Page, name: string) =>
  page.getByRole("banner").getByRole("button", { name })
const experiment = (page: Page) =>
  page.getByRole("menuitemcheckbox", { name: "Try realtime-tex" })
const choice = (page: Page, name: string) =>
  page.getByRole("menuitemradio", { name })

const threePages = `\\documentclass{article}
\\begin{document}
First words.
\\newpage
Second words.
\\newpage
Third words.
\\end{document}
`

async function openThreePages(page: Page, name: string) {
  await createProject(page, name, "LaTeX")
  await waitForEditor(page)
  await replaceAll(page, threePages)
  await isBuilt(page, { timeout: 30_000 })
}

async function turnOn(page: Page) {
  await engine(page, "Engine Texyon").click()
  await expect(choice(page, "realtime-tex")).toHaveCount(0)
  await experiment(page).click()
  await expect(choice(page, "realtime-tex")).toBeVisible()
}

/** What is on a page, to see that it changed. */
const pixels = (page: Page, number = 1) =>
  drawing(page, number).evaluate((element) =>
    element instanceof HTMLCanvasElement ? element.toDataURL() : ""
  )

test("builds the new article with LuaLaTeX without changing settings", async ({
  page,
}) => {
  test.slow()
  await createProject(page, "Article", "LaTeX")
  await turnOn(page)
  await page.keyboard.press("Escape")
  await expect(engine(page, "Engine realtime-tex Exact")).toBeVisible()
  await expect(drawing(page)).toBeVisible({ timeout: 60_000 })
  await isBuilt(page, { timeout: 60_000 })
  await expect(page.getByText("No problems")).toBeVisible()
  await expect(sheet(page, 1)).toContainText("Donald E. Knuth")
})

test("types, finds an error, jumps and exports with the new engine", async ({
  page,
}) => {
  test.slow()
  const loaded: string[] = []
  page.context().on("request", (request) => loaded.push(request.url()))
  await openThreePages(page, "New engine")
  // The names of the engine's files, which Vite adds a hash to.
  const ofEngine =
    /\/(?:host|core|hash)-[\w-]+\.wasm$|\/rtex-worker-[\w-]+\.js$|\/texlive\//
  expect(loaded.filter((url) => ofEngine.test(url))).toEqual([])

  await expect(engine(page, "Engine Texyon Approximate")).toBeVisible()
  await turnOn(page)
  await page.keyboard.press("Escape")
  // Nobody has to choose it, because it is the exact one.
  await expect(engine(page, "Engine realtime-tex Exact")).toBeVisible()
  await expect(page.getByText("of 3", { exact: true })).toBeAttached()
  await isBuilt(page, { timeout: 60_000 })
  for (const name of ["host", "core", "hash"]) {
    const isModule = new RegExp(`/${name}-[\\w-]+\\.wasm$`)
    expect(loaded.filter((url) => isModule.test(url))).toHaveLength(1)
  }
  expect(loaded.some((url) => url.includes("/api/v1/texlive/"))).toBe(true)

  await test.step("typing changes the page", async () => {
    await expect.poll(() => pixels(page)).not.toBe("")
    const before = await pixels(page)
    await goTo(page, "First words")
    await page.keyboard.type(" And more")
    await expect.poll(() => pixels(page)).not.toBe(before)
    await isBuilt(page, { timeout: 30_000 })
  })

  await test.step("an error is where it is, and goes", async () => {
    await page.keyboard.press("Enter")
    await page.keyboard.insertText("\\nonsense")
    await expect(problemCount(page, /error/)).toBeVisible({ timeout: 30_000 })
    await expect(editor(page).locator(".squiggly-error")).toBeVisible()
    await page.keyboard.press("Shift+Home")
    await page.keyboard.press("Delete")
    await isBuilt(page, { timeout: 30_000 })
  })

  await test.step("jumps to the page, and back", async () => {
    await goTo(page, "Third words")
    await page.keyboard.press("Alt+Enter")
    await expect(drawing(page, 3)).toBeInViewport()
    await goTo(page, "First words")
    await page.keyboard.press("Alt+Enter")
    await expect(drawing(page, 1)).toBeInViewport()
    // The first line of an article on US letter paper, in points.
    const box = (await sheet(page, 1).boundingBox())!
    const scale = box.width / 612
    await page.mouse.click(box.x + 160 * scale, box.y + 128 * scale)
    await expect(editor(page).locator(".unitex-jump")).toBeVisible()
  })

  await test.step("keeps a PDF", async () => {
    const pdf = await download(page, () =>
      fromMenu(page, "File", "Download PDF")
    )
    expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-")
    expect(pdf.content.includes("LuaTeX")).toBe(true)
  })

  await test.step("stays on after a reload, until someone turns it off", async () => {
    await page.reload()
    await engine(page, "Engine realtime-tex").click()
    await expect(experiment(page)).toBeChecked()
    await choice(page, "realtime-tex").click()
    await expect(engine(page, "Engine realtime-tex Exact")).toBeVisible()
    await engine(page, "Engine realtime-tex").click()
    await experiment(page).click()
    await expect(choice(page, "realtime-tex")).toHaveCount(0)
    // Also where somebody had chosen it.
    await expect(choice(page, "Automatic")).toBeChecked()
    await page.keyboard.press("Escape")
    await expect(engine(page, "Engine Texyon Approximate")).toBeVisible()
    await page.reload()
    await expect(engine(page, "Engine Texyon Approximate")).toBeVisible()
    await isBuilt(page, { timeout: 30_000 })
  })
})

test("offers project settings once when the preview uses a different engine", async ({
  page,
}) => {
  test.slow()
  await openThreePages(page, "Article")
  await fromMenu(page, "File", "Project settings")
  const settings = page.getByRole("dialog", { name: "Project settings" })
  const compiler = settings.getByRole("combobox", { name: "Compiler" })
  await expect(compiler).toContainText("LuaLaTeX")
  await compiler.click()
  await page.getByRole("option", { name: "XeLaTeX" }).click()
  await settings.getByRole("button", { name: "Save" }).click()
  await turnOn(page)
  const notice = page
    .getByRole("status")
    .filter({ hasText: "Preview made with LuaLaTeX" })
  await expect(choice(page, "Automatic")).toBeChecked()
  await expect(notice).toHaveCount(0)
  await choice(page, "realtime-tex").click()
  await expect(notice).toBeVisible({ timeout: 60_000 })
  await isBuilt(page, { timeout: 60_000 })
  await notice.getByRole("button", { name: "Project settings" }).click()
  await expect(compiler).toContainText("XeLaTeX")
  await page.keyboard.press("Escape")
  await notice.getByRole("button", { name: "Close" }).click()
  await replaceAll(page, threePages.replace("First", "Changed"))
  await isBuilt(page, { timeout: 30_000 })
  await expect(notice).toHaveCount(0)
})

test.describe("without TeX Live on the server", () => {
  test.use({ allowedErrors: [/404/] })
  test("says so where the engine would be chosen", async ({ page }) => {
    await page.route(manifest, (route) => route.fulfill({ status: 404 }))
    await openThreePages(page, "No files")
    await turnOn(page)
    await expect(choice(page, "realtime-tex")).toBeDisabled()
    await expect(choice(page, "realtime-tex")).toContainText(
      "TeX Live is not on the server"
    )
    await page.keyboard.press("Escape")
    await expect(engine(page, "Engine Texyon Approximate")).toBeVisible()
  })
})

test("a bibliography fills the second page", async ({ page }) => {
  test.slow()
  await openThreePages(page, "References")
  await turnOn(page)
  await choice(page, "realtime-tex").click()
  await expect(engine(page, "Engine realtime-tex")).toBeVisible()
  await replaceAll(
    page,
    String.raw`\documentclass{article}
\begin{document}
See \cite{knuth1984}.
\newpage
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`
  )
  await expect(page.getByText("of 2", { exact: true })).toBeAttached({
    timeout: 60000,
  })
  await isBuilt(page, { timeout: 30000 })
  await expect(drawing(page, 2)).toBeAttached()
})

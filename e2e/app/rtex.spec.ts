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
  "**/api/v1/texlive/4d623e84902caa0087d549a54b2584ac737f63ec1b3c4ebbc71ff3205e16a744"

const engine = (page: Page, name: string) =>
  page.getByRole("banner").getByRole("button", { name })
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

/** What is on a page, to see that it changed. */
const pixels = (page: Page, number = 1) =>
  drawing(page, number).evaluate((element) =>
    element instanceof HTMLCanvasElement ? element.toDataURL() : ""
  )

/**
 * Keeps the questions for a place in the source from the engine. The result asks
 * them, waits for the answers, and says how many there were.
 */
async function holdJumps(page: Page) {
  const held = await page.evaluateHandle(() => {
    const { postMessage } = Worker.prototype
    const held: (() => Promise<void>)[] = []
    Worker.prototype.postMessage = function (
      this: Worker,
      message: { type?: string; id?: number },
      options?: unknown
    ) {
      const send = () =>
        postMessage.call(this, message, options as StructuredSerializeOptions)
      if (message.type !== "pageToSource") return send()
      held.push(
        () =>
          new Promise((resolve) => {
            this.addEventListener("message", ({ data }) => {
              // After those who wait for it.
              if (data.id === message.id) setTimeout(resolve)
            })
            send()
          })
      )
    }
    return held
  })
  return () =>
    held.evaluate(async (held) => {
      await Promise.all(held.map((ask) => ask()))
      return held.length
    })
}

test("builds the new article with LuaLaTeX without changing settings", async ({
  page,
}) => {
  test.slow()
  await createProject(page, "Article", "LaTeX")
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
  // The names of the engine's files, which Vite adds a hash to.
  const ofEngine =
    /\/(?:host|core|hash)-[\w-]+\.wasm$|\/rtex-worker-[\w-]+\.js$|\/texlive\//
  await createProject(page, "Paper", "Typst")
  await isBuilt(page, { timeout: 30_000 })
  expect(loaded.filter((url) => ofEngine.test(url))).toEqual([])

  await openThreePages(page, "New engine")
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
    // The editor takes the focus between the two clicks, or the jump comes too
    // late. The word is selected both ways.
    const selected = () => page.evaluate(() => String(getSelection()).trim())
    await page.mouse.dblclick(box.x + 160 * scale, box.y + 128 * scale)
    await expect.poll(selected).toMatch(/^\w+$/)
    await page.mouse.click(box.x + 160 * scale, box.y + 400 * scale)
    expect(await selected()).toBe("")
    const answer = await holdJumps(page)
    await page.mouse.dblclick(box.x + 160 * scale, box.y + 128 * scale)
    expect(await selected()).toMatch(/^\w+$/)
    expect(await answer()).toBe(1)
    expect(await selected()).toMatch(/^\w+$/)
  })

  await test.step("keeps a PDF", async () => {
    const pdf = await download(page, () =>
      fromMenu(page, "File", "Download PDF")
    )
    expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-")
    expect(pdf.content.includes("LuaTeX")).toBe(true)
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
  const notice = page
    .getByRole("status")
    .filter({ hasText: "Preview made with LuaLaTeX" })
  await engine(page, "Engine Texyon Exact").click()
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
    await engine(page, "Engine Texyon Approximate").click()
    await expect(choice(page, "realtime-tex")).toBeDisabled()
    await expect(choice(page, "realtime-tex")).toContainText(
      "TeX Live is not on the server"
    )
  })
})

test("a bibliography fills the second page", async ({ page }) => {
  test.slow()
  await openThreePages(page, "References")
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

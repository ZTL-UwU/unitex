import type { Page } from "@playwright/test"

import { fromMenu } from "../menus.ts"
import {
  choose,
  download,
  goTo,
  lines,
  menuItem,
  unzip,
  useEngines,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { expect, test } from "./server.ts"

/*
 * What the formatters do is checked in packages/language-latex and
 * packages/language-typst, without a browser.
 */

const latex = String.raw`\documentclass{article}
\begin{document}
\begin{itemize}
\item First words.
\item Last words.
\end{itemize}
\end{document}
`
const formattedLatex = latex.replaceAll("\\item", "  \\item")

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    { name: "Paper.zip", mimeType: "application/zip", buffer: zipOf(files) }
  )
  await waitForEditor(page)
}

/** What the project has, which is Yjs's text and not Monaco's. */
async function stored(page: Page, path: string): Promise<string> {
  const { content } = await download(page, () =>
    fromMenu(page, "File", "Download project")
  )
  return Buffer.from(unzip(content)[path]!).toString()
}
/** The command, whose row also has its keys. */
async function inMenu(page: Page) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click()
  return page.getByRole("menuitem", { name: /^Format file/ })
}
const message = (page: Page) => page.locator(".monaco-editor-overlaymessage")

test.describe("LaTeX", () => {
  test.beforeEach(({ page }) => useEngines(page, "texyon"))

  test("is formatted from the menu, and one step undoes it", async ({
    page,
  }) => {
    const loaded: string[] = []
    page.on("request", (request) => loaded.push(request.url()))
    await open(page, { "main.tex": latex })
    await goTo(page, "First words.")
    expect(loaded.some((url) => url.includes("tex_fmt"))).toBe(false)

    await (await inMenu(page)).click()
    await expect.poll(() => stored(page, "main.tex")).toBe(formattedLatex)
    // The caret is still where it was.
    await page.keyboard.type(" More.")
    const more = formattedLatex.replace("First words.", "First words. More.")
    expect(await stored(page, "main.tex")).toBe(more)
    await page.keyboard.press("ControlOrMeta+z")
    await page.keyboard.press("ControlOrMeta+z")
    expect(await stored(page, "main.tex")).toBe(latex)
  })

  test("keeps what someone types while the formatter loads", async ({
    page,
  }) => {
    let letLoad = () => {}
    const mayLoad = new Promise<void>((resolve) => (letLoad = resolve))
    await page.route(/tex_fmt.*\.wasm/, async (route) => {
      await mayLoad
      await route.continue()
    })
    await open(page, { "main.tex": latex })
    await goTo(page, "First words.")
    const asked = page.waitForRequest(/tex_fmt.*\.wasm/)
    await page.keyboard.press("Shift+Alt+f")
    await asked
    await page.keyboard.type(" More.")
    letLoad()
    await expect
      .poll(() => stored(page, "main.tex"))
      .toBe(formattedLatex.replace("First words.", "First words. More."))
  })

  test("keeps the caret in its place among very many changes", async ({
    page,
  }) => {
    // Monaco makes one edit of more than a thousand.
    const items = Array.from({ length: 1500 }, (_, i) => `\\item Word ${i}.\n`)
    const text = latex.replace("\\item First words.\n", items.join(""))
    await open(page, { "main.tex": text })
    await goTo(page, "Word 700.")
    await page.keyboard.press("Shift+Alt+f")
    const formatted = text.replaceAll("\\item", "  \\item")
    await expect.poll(() => stored(page, "main.tex")).toBe(formatted)
    await expect(lines(page)).toContainText("Word 700.")
    await page.keyboard.type(" More.")
    expect(await stored(page, "main.tex")).toBe(
      formatted.replace("Word 700.", "Word 700. More.")
    )
  })

  test("waits for an input method", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium can act as one")
    let letLoad = () => {}
    const mayLoad = new Promise<void>((resolve) => (letLoad = resolve))
    await page.route(/tex_fmt.*\.wasm/, async (route) => {
      await mayLoad
      await route.continue()
    })
    await open(page, { "main.tex": latex })
    await goTo(page, "First words.")
    const asked = page.waitForRequest(/tex_fmt.*\.wasm/)
    await page.keyboard.press("Shift+Alt+f")
    await asked
    const inputMethod = await page.context().newCDPSession(page)
    await inputMethod.send("Input.imeSetComposition", {
      text: "ni",
      selectionStart: 2,
      selectionEnd: 2,
    })
    await expect(lines(page)).toContainText("First words.ni")
    const loaded = page.waitForResponse(/tex_fmt.*\.wasm/)
    letLoad()
    await (await loaded).finished()
    // Nothing tells that it waits, and formatting takes far less.
    await page.waitForTimeout(500)
    expect(await lines(page).innerText()).not.toMatch(/\s{2}\\item/)
    await inputMethod.send("Input.insertText", { text: "你" })
    await expect
      .poll(() => stored(page, "main.tex"))
      .toBe(formattedLatex.replace("First words.", "First words.你"))
  })

  test.describe("without the formatter", () => {
    test.use({ allowedErrors: [/net::ERR_FAILED/] })
    test("says so, and tries again when asked", async ({ page }) => {
      await page.route(/tex_fmt.*\.wasm/, (route) => route.abort())
      await open(page, { "main.tex": latex })
      await goTo(page, "First words.")
      await page.keyboard.press("Shift+Alt+f")
      await expect(message(page)).toContainText("could not be formatted")
      expect(await stored(page, "main.tex")).toBe(latex)

      await page.unroute(/tex_fmt.*\.wasm/)
      await page.keyboard.press("Shift+Alt+f")
      await expect.poll(() => stored(page, "main.tex")).toBe(formattedLatex)
    })
  })
})

test("Typst is formatted once it has no errors", async ({ page }) => {
  const text = "#let   f( x )=x\nWords. #f("
  await open(page, { "main.typ": text, "data.csv": "a\n" })
  await goTo(page, "Words. #f(")
  await page.keyboard.press("Shift+Alt+f")
  await expect(message(page)).toContainText("Correct the errors", {
    // Tinymist has to load first.
    timeout: 30_000,
  })
  expect(await stored(page, "main.typ")).toBe(text)

  await page.keyboard.type(" 1 )")
  await expect(message(page)).toHaveCount(0)
  await page.keyboard.press("Shift+Alt+f")
  await expect(lines(page)).toContainText("Words. #f(1)")
  expect(await stored(page, "main.typ")).toBe("#let f(x) = x\nWords. #f(1)\n")

  await page.getByRole("treeitem", { name: "data.csv" }).click()
  await expect(lines(page)).toHaveText("a")
  await expect(await inMenu(page)).toBeDisabled()
})

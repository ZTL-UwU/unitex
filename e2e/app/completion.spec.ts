import type { Page } from "@playwright/test"

import {
  choose,
  download,
  editor,
  goTo,
  lines,
  menuItem,
  status,
  unzip,
  useEngines,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { expect, test } from "./server.ts"

// Everything here runs the real Texyon.
test.beforeEach(({ page }) => useEngines(page, "real"))

const main = String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{graphicx}
\usepackage{own}
\begin{document}
First words.

Last words.
\nocite{*}
\input{chapters/results}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`
const project = {
  "main.tex": main,
  "own.sty": "\\newcommand{\\salinity}[1]{Sal(#1)}\n",
  "chapters/results.tex": String.raw`\section{Results of the cruise}\label{sec:results}
Some results.
`,
  "refs.bib": String.raw`@article{x80, author = {Osborn, Thomas R.}, title = {Vertical diffusion},
  journal = {JPO}, year = 1980}
@book{x84, author = {Knuth, Donald E.}, title = {The book}, year = 1984, publisher = {AW}}
`,
}

const list = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row")
/** The chosen row, which Tab and Enter take. */
const chosen = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row.focused")

async function open(page: Page) {
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    { name: "Paper.zip", mimeType: "application/zip", buffer: zipOf(project) }
  )
  await waitForEditor(page)
  // Monaco closes no brackets while the colours of a file are being worked out.
  await expect(
    lines(page).locator('[class*="mtk"]:not(.mtk1)').first()
  ).toBeVisible()
  await goTo(page, "First words.")
}

/** What the project has, which is Yjs's text and not Monaco's. */
async function stored(page: Page, path = "main.tex"): Promise<string> {
  const { content } = await download(page, () =>
    menuItem(
      page,
      page.getByRole("button", { name: "More" }),
      "Download project"
    )
  )
  return Buffer.from(unzip(content)[path]!).toString()
}
/** The new text between the first and the last words. */
async function written(page: Page): Promise<string> {
  const text = await stored(page)
  const [start, end] = main.split("First words.") as [string, string]
  expect(text.startsWith(`${start}First words.`)).toBe(true)
  expect(text.endsWith(end)).toBe(true)
  return text.slice(start.length + "First words.".length, -end.length)
}

test("a heading, a list and a formula, up to the preview", async ({ page }) => {
  await open(page)
  await page.keyboard.press("Enter")
  await page.keyboard.type("\\sec")
  await expect(chosen(page)).toContainText("\\section")
  await page.keyboard.press("Tab")
  await page.keyboard.type("Fresh heading")
  await page.keyboard.press("Tab")
  await page.keyboard.press("Enter")
  // Behind a whole command, Enter is a new line.
  await page.keyboard.type("\\centering")
  await expect(chosen(page)).toContainText("\\centering")
  await page.keyboard.press("Enter")
  await page.keyboard.type("\\begin{ite")
  await expect(chosen(page)).toContainText("itemize")
  await page.keyboard.press("Enter")
  await page.keyboard.type("one, $\\alp")
  await expect(chosen(page)).toContainText("\\alpha")
  const start = "\n\\section{Fresh heading}\n\\centering\n\\begin{itemize}\n"
  const end = "\n\\end{itemize}"
  await page.keyboard.press("Tab")
  expect(await written(page)).toBe(`${start}  \\item one, $\\alpha${end}`)

  const text = editor(page).locator(".native-edit-context, textarea").first()
  await text.focus()
  await page.keyboard.press("Control+Z")
  expect(await written(page)).toBe(`${start}  \\item one, $\\alp${end}`)
  await text.focus()
  await page.keyboard.press("Control+Shift+Z")
  await page.keyboard.type("$")
  expect(await written(page)).toBe(`${start}  \\item one, $\\alpha$${end}`)
  await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("No problems")).toBeAttached()
})

test("sources by author, labels and commands of other files", async ({
  page,
}) => {
  await open(page)
  await page.keyboard.type(" \\cite{osb")
  await expect(list(page)).toHaveCount(1)
  await expect(chosen(page)).toContainText("x80")
  await expect(chosen(page)).toContainText("Osborn 1980")
  await page.keyboard.press("Enter")
  await page.keyboard.type(",knu")
  await expect(chosen(page)).toContainText("x84")
  await page.keyboard.press("Tab")
  await page.keyboard.press("End")
  await page.keyboard.type(" \\ref{cru")
  await expect(chosen(page)).toContainText("sec:results")
  await page.keyboard.press("Tab")
  await page.keyboard.press("End")
  await page.keyboard.type(" \\sali")
  await expect(chosen(page)).toContainText("own.sty")
  await page.keyboard.press("Tab")
  await page.keyboard.type("4")
  expect(await written(page)).toBe(
    " \\cite{x80,x84} \\ref{sec:results} \\salinity{4}"
  )
  await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("No problems")).toBeAttached()
})

test("opens nothing in prose, and explains a source", async ({ page }) => {
  await open(page)
  await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
  await page.keyboard.type(
    " We measured, as (a) said, 5\\% of \\\\ all % \\ref{se"
  )
  // Longer than Monaco waits before it asks.
  await page.waitForTimeout(300)
  await expect(list(page)).toHaveCount(0)
  await goTo(page, "Last words.")
  await page.keyboard.insertText(" \\cite{x80}")
  // What a build changes on the page closes the box.
  await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
  await lines(page).getByText("x80").hover()
  const box = page.locator(".monaco-hover:visible")
  await expect(box).toContainText("Vertical diffusion")
})

test("someone else edits while the list is open", async ({ page, context }) => {
  await open(page)
  const other = await context.newPage()
  await other.goto(page.url())
  await waitForEditor(other)
  await goTo(other, "\\usepackage{graphicx}")
  await page.bringToFront()
  await page.keyboard.type(" \\ref{sec")
  await expect(chosen(page)).toContainText("sec:results")
  await other.keyboard.press("Enter")
  await other.keyboard.type("% more")
  await expect(lines(page)).toContainText("% more")
  // The list closes, because the caret has moved. The next letter opens it.
  await page.keyboard.type(":r")
  await expect(chosen(page)).toContainText("sec:results")

  // An edit between the caret and the brace closes it too.
  await goTo(other, "\\ref{sec:r")
  await other.keyboard.press("ArrowLeft")
  await other.keyboard.type("XY")
  await expect(lines(page)).toContainText("sec:rXY}")
  await expect(list(page)).toHaveCount(0)
  // Asked again, it replaces the whole name that is there now.
  await page.keyboard.press("Control+Space")
  await expect(chosen(page)).toContainText("sec:results")
  await page.keyboard.press("Tab")
  const text = await stored(page)
  expect(text).toContain("\\usepackage{graphicx}\n% more\n")
  expect(text).toContain("First words. \\ref{sec:results}\n")
})

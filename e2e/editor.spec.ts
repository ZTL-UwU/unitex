import type { Page } from "@playwright/test"

import { fromMenu } from "./menus.ts"
import { expect, test } from "./sample.ts"

interface Range {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}
/** The parts of Monaco's API and of the sample page that these tests use. */
interface Editor {
  getValue(): string
  getModel(): { setValue(text: string): void }
  getPosition(): { lineNumber: number; column: number }
  setPosition(position: { lineNumber: number; column: number }): void
  getSelection(): Range
  setSelection(
    selection: Record<
      `${"selectionStart" | "position"}${"LineNumber" | "Column"}`,
      number
    >
  ): void
  getScrollTop(): number
  setScrollTop(top: number): void
  getVisibleRanges(): { startLineNumber: number; endLineNumber: number }[]
  getAction(id: string): { run(): Promise<void> }
  focus(): void
}
declare global {
  var monaco: {
    editor: {
      getEditors(): Editor[]
      getDiffEditors(): unknown[]
      getModels(): {
        isDisposed(): boolean
        uri: { toString(): string }
        applyEdits(edits: { range: Range; text: string }[]): void
        getAllDecorations(): { options: { description: string } }[]
      }[]
      getModelMarkers(filter: object): {
        resource: { path: string }
        startLineNumber: number
        startColumn: number
        endColumn: number
        message: string
      }[]
    }
  }
  var sample: {
    calls: string[]
    models: { isDisposed(): boolean }[]
    places: { path: string; line: number; column?: number }[]
  }
  /** What a test expects to be freed. */
  var left: [name: string, ref: WeakRef<object>][]
}

/** The colour of the first token on the screen that contains this text. */
const colour = (page: Page, text: string) =>
  page.evaluate((text) => {
    const tokens = document.querySelectorAll(".view-line span[class*=mtk]")
    const found = [...tokens].find((token) =>
      token.textContent.replaceAll("\u00a0", " ").includes(text)
    )
    return found ? getComputedStyle(found).color : null
  }, text)

/** Waits until all of these have a colour other than that of plain text. */
async function expectColours(page: Page, plain: string, texts: string[]) {
  for (const text of texts) {
    await expect
      .poll(async () => {
        const [a, b] = [await colour(page, text), await colour(page, plain)]
        return a !== null && b !== null && a !== b
      }, `${text} has a colour`)
      .toBe(true)
  }
}

const reveal = (page: Page, line: number) =>
  page.evaluate((lineNumber) => {
    const editor = monaco.editor.getEditors()[0]!
    editor.setPosition({ lineNumber, column: 1 })
    editor.setScrollTop((lineNumber - 3) * 21)
    editor.focus()
  }, line)

const text = (page: Page) =>
  page.evaluate(() => monaco.editor.getEditors()[0]!.getValue())

const tab = (page: Page, name: string) => page.getByRole("tab", { name })
const editorText = (page: Page) => page.locator(".monaco-editor .view-lines")

test("LaTeX has colours, and so has the code inside", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expectColours(page, "We measured", [
    "section",
    "% TODO",
    "frac",
    "sec:methods",
  ])
  await reveal(page, 34)
  await expectColours(page, "sensor cage", ["def", "return", '"""Gradient'])
  expect(await colour(page, "def")).not.toBe(await colour(page, '"""Gradient'))
})

test("Typst has colours, also after a block of code", async ({
  page,
  openSample,
}) => {
  await openSample("typst")
  await expectColours(page, "We measured", [
    "set",
    "// TODO",
    "<methods>",
    "@osborn1980",
  ])
  await reveal(page, 30)
  await expectColours(page, "tidal", ["note", "def", "return"])
})

test("a grammar that does not load leaves a working editor", async ({
  page,
}) => {
  await page.route(/\/latex-[^/]+\.js$/, (route) => route.abort())
  const warning = page.waitForEvent("console", (m) => m.type() === "warning")
  await page.goto("/sample.html?state=main")
  expect((await warning).text()).toContain("No colours for latex")

  expect(await colour(page, "section")).toBe(await colour(page, "We measured"))
  await reveal(page, 1)
  await page.keyboard.type("typed ")
  expect(await text(page)).toMatch(/^typed \\section/)

  // The next file in this language tries again.
  await page.unroute(/\/latex-[^/]+\.js$/)
  await page.getByRole("treeitem", { name: "results.tex" }).click()
  await tab(page, "methods.tex").click()
  await expectColours(page, "We measured", ["section"])
})

test("a file comes back as it was left", async ({ page, openSample }) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  const state = () =>
    page.evaluate(() => {
      const editor = monaco.editor.getEditors()[0]!
      return {
        caret: editor.getPosition(),
        top: editor.getScrollTop(),
        visible: editor.getVisibleRanges(),
      }
    })
  // Fold the figure, then leave the caret elsewhere.
  await reveal(page, 21)
  await page.keyboard.press("ControlOrMeta+Shift+BracketLeft")
  await expect
    .poll(async () => (await state()).visible.length, "folded")
    .toBe(2)
  await reveal(page, 17)
  const left = await state()
  expect(left.top).toBeGreaterThan(0)

  await tab(page, "main.tex").click()
  await expect(editorText(page)).toContainText("documentclass")
  expect((await state()).caret.lineNumber).toBe(1)
  await tab(page, "methods.tex").click()
  await expect.poll(state).toEqual(left)

  // The same when the whole panel was hidden.
  await fromMenu(page, "View", "Preview")
  await fromMenu(page, "View", "Editor and preview")
  await expect.poll(state).toEqual(left)
})

test("a hidden file keeps its caret at the text that others move", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  await reveal(page, 17)
  /** Letter by letter, the text around the caret and where it is drawn. */
  const state = () =>
    page.evaluate(() => {
      const editor = monaco.editor.getEditors()[0]!
      const { startLineNumber, startColumn, endLineNumber, endColumn } =
        editor.getSelection()
      const [line, end] = [startLineNumber, endLineNumber]
      return {
        selected: [line, startColumn, end, endColumn],
        text: editor.getValue().split("\n")[line - 1],
        fromTop: (line - 1) * 21 - editor.getScrollTop(),
      }
    })
  const model = await page.evaluateHandle(() =>
    monaco.editor
      .getModels()
      .find(({ uri }) => `${uri}`.endsWith("methods.tex"))!
  )
  const edit = (line: number, column: number, text: string) =>
    model.evaluate(
      (model, { line, column, text }) =>
        model.applyEdits([
          {
            range: {
              startLineNumber: line,
              startColumn: column,
              endLineNumber: line,
              endColumn: column,
            },
            text,
          },
        ]),
      { line, column, text }
    )

  const left = await state()
  await tab(page, "main.tex").click()
  await expect(editorText(page)).toContainText("documentclass")
  await edit(1, 1, "% one\n% two\n")
  // Exactly at the caret. It stays before that.
  await edit(19, 1, "new ")
  await tab(page, "methods.tex").click()
  await expect.poll(state).toEqual({
    selected: [19, 1, 19, 1],
    text: `new ${left.text}`,
    fromTop: left.fromTop,
  })

  // A selection keeps its text, from either end.
  for (const backwards of [false, true]) {
    await page.evaluate((backwards) => {
      const [start, end] = [5, 9]
      monaco.editor.getEditors()[0]!.setSelection({
        selectionStartLineNumber: 19,
        selectionStartColumn: backwards ? end : start,
        positionLineNumber: 19,
        positionColumn: backwards ? start : end,
      })
    }, backwards)
    await tab(page, "main.tex").click()
    await edit(19, 9, "b")
    await edit(19, 5, "a")
    await tab(page, "methods.tex").click()
    await expect
      .poll(async () => (await state()).selected)
      .toEqual([19, 6, 19, 10])
    expect(
      await page.evaluate(
        () => monaco.editor.getEditors()[0]!.getPosition().column
      )
    ).toBe(backwards ? 6 : 10)
  }
  // The places that it remembered are gone from the model.
  expect(
    await model.evaluate((model) =>
      model
        .getAllDecorations()
        .filter(({ options }) => options.description === "remembered-place")
    )
  ).toEqual([])
})

test("line numbers keep their distance from the edge", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("We measured")
  /** The space before the longest number, in pixels. */
  const gap = () =>
    page.evaluate(() => {
      const margin = document.querySelector(".monaco-editor .margin")!
      const numbers = [...margin.querySelectorAll(".line-numbers")]
      const starts = numbers.map((number) => {
        const range = document.createRange()
        range.selectNodeContents(number)
        return range.getBoundingClientRect().left
      })
      return Math.min(...starts) - margin.getBoundingClientRect().left
    })
  for (const lines of [1200, 12_000]) {
    await page.evaluate((lines) => {
      const editor = monaco.editor.getEditors()[0]!
      editor.getModel().setValue("text\n".repeat(lines))
      editor.setScrollTop(lines * 21)
    }, lines)
    await expect(
      page.locator(".line-numbers", { hasText: String(lines) })
    ).toBeVisible()
    await expect.poll(gap).toBeGreaterThan(5)
  }
})

test("the theme follows the app in an open editor", async ({
  page,
  openSample,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  await openSample("main")
  await expectColours(page, "We measured", ["section"])
  const look = async () => ({
    editor: await page
      .locator(".monaco-editor-background")
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    app: await page.evaluate(() => {
      // Converts oklch() to rgb().
      const context = document.createElement("canvas").getContext("2d")!
      context.fillStyle = getComputedStyle(document.body).backgroundColor
      context.fillRect(0, 0, 1, 1)
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data
      return `rgb(${r}, ${g}, ${b})`
    }),
    token: await colour(page, "section"),
  })
  const light = await look()
  expect(light.editor).toBe(light.app)

  await page.emulateMedia({ colorScheme: "dark" })
  await expect.poll(async () => (await look()).editor).not.toBe(light.editor)
  await expect.poll(() => colour(page, "section")).not.toBe(light.token)
  const dark = await look()
  expect(dark.editor).toBe(dark.app)

  await page.emulateMedia({ colorScheme: "light" })
  await expect.poll(look).toEqual(light)
})

test("problems are marked, also in files opened later", async ({
  page,
  openSample,
}) => {
  await openSample("document-errors")
  await expect(page.locator(".squiggly-error")).toBeVisible()
  const markers = () =>
    page.evaluate(() =>
      monaco.editor
        .getModelMarkers({})
        .map((m) => [
          m.resource.path.split("/").at(-1),
          m.startLineNumber,
          m.startColumn,
          m.endColumn,
        ])
    )
  expect(await markers()).toEqual([
    // The command, from its first column.
    ["methods.tex", 11, 32, 40],
    // Only the line is known.
    ["methods.tex", 18, 1, expect.any(Number)],
  ])
  await page.getByRole("treeitem", { name: "introduction.tex" }).click()
  await expect.poll(markers).toHaveLength(3)

  await tab(page, "methods.tex").click()
  await page.getByText("salinty", { exact: false }).first().hover()
  const hover = page.locator(".monaco-hover:not(.hidden)")
  await expect(hover).toContainText("Did you mean \\salinity?")
  await expect(hover.getByText("quick fixes")).toBeHidden()
})

test("a problem opens its file at its line", async ({ page, openSample }) => {
  await openSample("document-errors")
  await expect(editorText(page)).toContainText("Methods")
  const caret = () =>
    page.evaluate(() => monaco.editor.getEditors()[0]!.getPosition())

  await page.getByRole("button", { name: /^.*Undefined control/ }).click()
  await expect.poll(caret).toEqual({ lineNumber: 11, column: 32 })
  // One for each line on the screen that the long line wraps to.
  await expect(page.locator(".unitex-jump").first()).toBeVisible()
  await expect(page.locator(".unitex-jump")).toHaveCount(0)
  await page.keyboard.type("!")
  expect(await text(page)).toContain("from !\\salinty")

  // Not open yet.
  await page.getByRole("button", { name: /Overfull/ }).click()
  await expect(tab(page, "introduction.tex")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await expect.poll(caret).toMatchObject({ lineNumber: 9 })
  await expect(page.locator(".unitex-jump").first()).toBeInViewport()
})

test("a double click or Alt+Enter reports the place", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  const places = () => page.evaluate(() => sample.places)
  await editorText(page).getByText("covers a full").click()
  expect(await places()).toEqual([])
  await editorText(page).getByText("covers a full").dblclick()
  const path = "chapters/methods.tex"
  await expect
    .poll(places)
    .toEqual([{ path, line: 7, column: expect.any(Number) }])

  await reveal(page, 5)
  await page.keyboard.press("Alt+Enter")
  await expect
    .poll(async () => (await places())[1])
    .toEqual({
      path,
      line: 5,
      column: 1,
    })
})

test("the menu and the palette only offer what works", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  await editorText(page).getByText("covers a full").click({ button: "right" })
  const items = page.getByRole("menu").getByRole("menuitem")
  await expect(items).toHaveText([
    /^Show in preview/,
    /^Change All Occurrences/,
    /^Cut/,
    /^Copy/,
    /^Paste/,
    /^Command Palette/,
  ])
  await page.keyboard.press("Escape")
  await expect(items).toHaveCount(0)

  await page.keyboard.press("F1")
  const palette = page.getByRole("textbox", { name: "Type to narrow" })
  const foldAll = page.getByRole("option", { name: /^Fold All,/ })
  for (const missing of ["definition", "rename", "developer", "import fold"]) {
    await palette.fill(">fold")
    await expect(foldAll).toBeVisible()
    await palette.fill(`>${missing}`)
    await expect(foldAll).toHaveCount(0)
    const options = page.getByRole("option", { name: missing })
    await expect(options).toHaveCount(0)
  }
})

test("a file that is not text says so and cannot be edited", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  await page.getByRole("treeitem", { name: "figures" }).click()
  await page.getByRole("treeitem", { name: "salinity.pdf" }).click()
  await expect(page.getByText("This file is not text")).toBeVisible()
  await reveal(page, 1)
  await page.keyboard.type("a")
  expect(await text(page)).toBe("")
})

test("closing files frees their models", async ({ page, openSample }) => {
  await openSample("main")
  await expect(editorText(page)).toContainText("Methods")
  const models = () =>
    page.evaluate(() => [
      monaco.editor.getModels().length,
      sample.models.filter((model) => !model.isDisposed()).length,
    ])
  expect(await models()).toEqual([3, 3])

  // The binding hears of everything, in this order. React's strict mode mounts
  // the page twice, so only look at what happens from here on.
  await page.evaluate(() => (sample.calls.length = 0))
  await tab(page, "methods.tex").press("Delete")
  expect(await page.evaluate(() => sample.calls)).toEqual([
    "hidden chapters/methods.tex",
    "shown references.bib",
    "dispose chapters/methods.tex",
  ])
  expect(await models()).toEqual([2, 2])

  await page.keyboard.press("Delete")
  await page.keyboard.press("Delete")
  await expect(page.getByText("No file open")).toBeVisible()
  expect(await models()).toEqual([0, 0])

  // The same editor serves the next file.
  await page.getByRole("treeitem", { name: "main.tex" }).click()
  await expect(editorText(page)).toContainText("documentclass")
  expect(await models()).toEqual([1, 1])
  expect(await page.evaluate(() => monaco.editor.getEditors().length)).toBe(1)
})

test("the diff view is computed in the worker and leaves nothing behind", async ({
  page,
  openSample,
}) => {
  const warnings: string[] = []
  page.on("console", (m) => m.type() === "warning" && warnings.push(m.text()))
  await openSample("diff")
  await expect(page.locator(".line-insert").first()).toBeVisible()
  await expect(page.locator(".line-delete").first()).toBeVisible()
  // One for the page: both editors share it.
  expect(page.workers()).toHaveLength(1)
  expect(warnings).toEqual([])

  await page.evaluate(() => {
    const { getDiffEditors, getModels } = monaco.editor
    globalThis.left = Object.entries({
      view: getDiffEditors()[0] as object,
      before: getModels().find(({ uri }) => /diff.*before/.test(`${uri}`))!,
      after: getModels().find(({ uri }) => /diff.*after/.test(`${uri}`))!,
    }).map(([name, object]) => [name, new WeakRef(object)])
  })
  await tab(page, "methods.tex").press("Delete")
  await page.keyboard.press("Delete")
  await page.keyboard.press("Delete")
  await expect(page.getByText("No file open")).toBeVisible()
  expect(
    await page.evaluate(() => [
      monaco.editor.getDiffEditors().length,
      monaco.editor.getModels().length,
      document.querySelectorAll(".monaco-diff-editor").length,
    ])
  ).toEqual([0, 0, 0])
  // Monaco colours the rest of a file when the browser is idle, and the waiting
  // callback holds the model. Chromium runs none on a page where nothing
  // happens, so move the mouse.
  let x = 300
  await expect
    .poll(async () => {
      await page.mouse.move(x++, 300)
      await page.requestGC()
      return page.evaluate(() =>
        left.filter(([, ref]) => ref.deref()).map(([name]) => name)
      )
    }, "still in memory")
    .toEqual([])
})

test.describe("language services", () => {
  const suggestions = (page: Page) =>
    page.locator(".suggest-widget.visible .monaco-list-row")
  /** Types on a new line, and says what is on it later. */
  async function typeLine(page: Page, typed: string) {
    await reveal(page, 5)
    // Twice, because the first only goes to the end of the wrapped line.
    await page.keyboard.press("End")
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await page.keyboard.type(typed)
  }
  const line = async (page: Page) => (await text(page)).split("\n")[5]

  test("completions fill in places and ask for the next", async ({
    page,
    openSample,
  }) => {
    await openSample("main")
    await expect(editorText(page)).toContainText("Methods")
    await typeLine(page, "Then \\zz")
    await expect(suggestions(page)).toHaveCount(3)
    await expect(suggestions(page).first()).toContainText("\\zzcite")
    await page.keyboard.type("fr")
    await expect(suggestions(page)).toHaveCount(1)
    await expect(suggestions(page)).toContainText("sample")
    await page.keyboard.press("Tab")
    expect(await line(page)).toBe("Then \\zzfrac{a}{b}")
    await page.keyboard.type("x")
    await page.keyboard.press("Tab")
    await page.keyboard.type("y")
    await page.keyboard.press("Tab")

    await page.keyboard.type(" \\zzci")
    await expect(suggestions(page)).toHaveCount(1)
    await page.keyboard.press("Enter")
    await expect(suggestions(page)).toHaveText(/doe-2020:a/)
    await page.keyboard.type("doe")
    await expect(suggestions(page)).toHaveCount(1)
    await page.keyboard.press("Enter")
    expect(await line(page)).toBe("Then \\zzfrac{x}{y} \\zzcite{doe-2020:a}")
  })

  test("nothing opens in prose, and Enter stays Enter", async ({
    page,
    openSample,
  }) => {
    await openSample("main")
    await expect(editorText(page)).toContainText("Methods")
    await typeLine(page, "We measured the salin")
    // Longer than Monaco waits before it asks.
    await page.waitForTimeout(500)
    await expect(suggestions(page)).toHaveCount(0)
    await page.keyboard.press("Enter")
    expect(await line(page)).toBe("We measured the salin")
  })

  test("explains what is under the pointer, without HTML", async ({
    page,
    openSample,
  }) => {
    await openSample("main")
    await expect(editorText(page)).toContainText("Methods")
    await typeLine(page, "\\zzz(1, ")
    const call = page.locator(".parameter-hints-widget.visible")
    await expect(call).toContainText("zz(one, two)")
    await expect(call.locator(".parameter.active")).toHaveText("two")
    await page.keyboard.press("Escape")
    await editorText(page).getByText("\\zzz").first().hover()
    const hover = page.locator(".monaco-hover:visible")
    await expect(hover).toContainText("Column")
    await expect(hover.locator("b")).toHaveCount(0)
  })

  test("goes on after a service has failed", async ({ page, openSample }) => {
    await openSample("main")
    await expect(editorText(page)).toContainText("Methods")
    const warnings: string[] = []
    page.on("console", (message) => warnings.push(message.text()))
    await typeLine(page, "\\zzfail")
    await page.keyboard.press("Escape")
    // The editor can miss a pointer that arrives while it still draws the line.
    await expect(async () => {
      await page.mouse.move(0, 0)
      await editorText(page).getByText("\\zzfail").first().hover()
      await expect
        .poll(() => warnings.join(), { timeout: 2000 })
        .toContain("service failed")
    }).toPass()
    await page.keyboard.type(" \\zz")
    await expect(suggestions(page)).toHaveCount(3)
  })
})

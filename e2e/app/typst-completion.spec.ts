import type { Page } from "@playwright/test"

import {
  choose,
  drawing,
  goTo,
  isBuilt,
  lines,
  menuItem,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { expect, test } from "./server.ts"

/*
 * Tinymist, in the app as users get it. What it answers is checked in
 * packages/language-typst, without a browser.
 */

const paper = {
  "main.typ": `#import "lib/tools.typ": shout
#include "chapters/one.typ"

Write here.

#bibliography("refs.bib")
`,
  "chapters/one.typ": "= First steps <first>\n",
  "lib/tools.typ": `/// Says it louder.
#let shout(body, times: 1) = [#upper(body)#("!" * times)]
`,
  "refs.bib": `@book{knuth84,
  author = {Donald Knuth}, title = {The {TeX}book}, year = 1984, publisher = {A}
}
`,
}

async function openPaper(page: Page, files: Record<string, string> = paper) {
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    {
      name: "Paper.zip",
      mimeType: "application/zip",
      buffer: zipOf(files),
    }
  )
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
}

const suggestions = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row")
const focused = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row.focused")
const line = (page: Page, text: string | RegExp) =>
  lines(page).locator(".view-line").filter({ hasText: text })

/** The first answer needs Tinymist, which downloads after the first preview. */
const slow = { timeout: 30_000 }

test("completes a function and its parameters", async ({ page }) => {
  await openPaper(page)
  await goTo(page, "Write here.")
  await page.keyboard.type(" #uppe")
  await expect(focused(page)).toContainText("upper", slow)
  await page.keyboard.press("Tab")
  await page.keyboard.type('"loud"')
  await expect(line(page, "Write here.")).toHaveText(
    'Write here. #upper("loud")'
  )
  await isBuilt(page)

  // One step takes the completion back, and the build follows.
  await page.keyboard.press("End")
  await page.keyboard.type(" #shou")
  await expect(focused(page)).toContainText("shout")
  await page.keyboard.press("Tab")
  await expect(line(page, "Write here.")).toContainText("#shout()")
  await expect(page.locator(".parameter-hints-widget.visible")).toContainText(
    "shout(body"
  )
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await page.keyboard.press("Control+Z")
  await expect(line(page, "Write here.")).toHaveText(
    'Write here. #upper("loud") #shou'
  )
  await page.keyboard.press("Control+Shift+Z")
  await expect(line(page, "Write here.")).toContainText("#shout()")
  await page.keyboard.press("End")
  await page.keyboard.type(" #text(")
  await expect(suggestions(page).first()).toBeVisible()
  await page.keyboard.type("fil")
  await expect(focused(page)).toContainText("fill")
  await page.keyboard.press("Tab")
  await expect(line(page, "Write here.")).toContainText("#text(fill: )")
  await page.keyboard.type("re")
  await expect(focused(page)).toContainText("red")
  await page.keyboard.press("Enter")
  await expect(line(page, "Write here.")).toContainText("#text(fill: red)")

  // Let the build report the empty shout() and dismiss the parameter hints.
  // Either can close the hover while Tinymist is answering.
  await expect(
    page.getByRole("button", { name: /missing argument: body/ })
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".parameter-hints-widget.visible")).toHaveCount(0)
  await line(page, "Write here.").getByText("shout").hover()
  const hover = page.locator(".monaco-hover:visible")
  await expect(hover).toContainText("Says it louder.")
  await expect(hover).toContainText("times: int = 1")
})

test("completes labels, citations and names from other files", async ({
  page,
}) => {
  await openPaper(page)
  await goTo(page, "Write here.")
  await page.keyboard.type(" See @")
  await expect(suggestions(page)).toHaveCount(2, slow)
  await expect(suggestions(page).filter({ hasText: "first" })).toContainText(
    "First steps"
  )
  await page.keyboard.type("texb")
  await expect(suggestions(page)).toHaveCount(1)
  await expect(suggestions(page)).toContainText("knuth84")
  await expect(suggestions(page)).toContainText("The TeXbook")
  await page.keyboard.press("Enter")
  await expect(line(page, "Write here.")).toHaveText("Write here. See @knuth84")
  await isBuilt(page)

  await page.keyboard.press("Enter")
  await page.keyboard.type('#import "@preview/greet:1.2.3": gr')
  // The package is on its way when this is first asked.
  await expect(async () => {
    await page.keyboard.press("Escape")
    await page.keyboard.press("Control+Space")
    await expect(focused(page)).toContainText("greet", { timeout: 1000 })
  }).toPass(slow)
  await page.keyboard.press("Tab")
  await expect(line(page, "preview")).toHaveText(
    '#import "@preview/greet:1.2.3": greet'
  )
})

test.describe("without Tinymist", () => {
  test.use({ allowedErrors: [/Failed to load resource/] })

  test("the editor goes on", async ({ page, context }) => {
    let tries = 0
    await context.route(/tinymist_bg.*\.wasm/, (route) => {
      tries++
      return route.fulfill({ status: 500, body: "" })
    })
    await openPaper(page)
    await goTo(page, "Write here.")
    await page.keyboard.type(" #upper[x] and @knuth84")
    await expect.poll(() => tries, slow).toBe(2)
    await expect(line(page, "Write here.")).toHaveText(
      "Write here. #upper[x] and @knuth84"
    )
    await isBuilt(page)
    // Paths need no server.
    await page.keyboard.type(' #include "')
    await expect(suggestions(page)).toHaveCount(2)
    await page.waitForTimeout(2500)
    expect(tries).toBe(2)
  })
})

test("loads after the first preview, in a worker that can load nothing", async ({
  page,
}) => {
  const loaded: string[] = []
  page.on("request", (request) => {
    const file = /(tinymist|typst_ts|LibertinusSerif)[\w-]*\.\w+$/i.exec(
      request.url()
    )
    if (file) loaded.push(file[0])
  })
  const running = () =>
    page.workers().find((worker) => /tinymist/.test(worker.url()))
  await openPaper(page)
  await expect.poll(running, slow).toBeTruthy()
  const attempts = await running()!.evaluate(async () => {
    const outcome = (action: () => unknown) =>
      Promise.resolve()
        .then(action)
        .then(
          () => "worked",
          (error: unknown) => (error as Error).name
        )
    const { origin } = location
    return {
      fetch: await outcome(() => fetch(`${origin}/icon.svg`)),
      import: await outcome(() => import(`${origin}/icon.svg`)),
      eval: await outcome(() => new Function("return 1")()),
    }
  })
  expect(attempts).toEqual({
    fetch: "TypeError",
    import: "TypeError",
    eval: "EvalError",
  })
  // The compiler, its fonts and what draws the pages came first.
  expect(loaded.length).toBeGreaterThan(4)
  expect(loaded.findIndex((name) => /^tinymist/.test(name))).toBe(
    loaded.length - 2
  )
  await page.getByRole("button", { name: "All projects" }).click()
  await expect.poll(running).toBeUndefined()
})

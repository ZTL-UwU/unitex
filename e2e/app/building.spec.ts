import { cjkFont } from "@unitex/compiler-typst/policy"
import type { Page } from "@playwright/test"

import {
  createProject,
  download,
  drawing,
  editor,
  goTo,
  isBuilt,
  lines,
  menuItem,
  problemCount,
  sheet,
  useEngines,
  waitForEditor,
} from "./app.ts"
import { openHistory, version } from "../history-paper.ts"
import { nameVersion } from "../history.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

const problems = (page: Page) =>
  page.getByRole("region", { name: "Problems" }).getByRole("list")
const addLine = async (page: Page, after: string, text: string) => {
  await goTo(page, after)
  await page.keyboard.press("Enter")
  await page.keyboard.insertText(text)
}

test("shows an error where it is, keeps the preview, and recovers", async ({
  page,
}) => {
  await createProject(page, "Error", "Typst")
  await waitForEditor(page)
  await isBuilt(page, { timeout: 30_000 })
  await addLine(page, "- Another one", "#nonsense")
  await expect(problemCount(page, "1 error")).toBeVisible()
  await expect(
    page.getByText("This preview is from before the error")
  ).toBeVisible()
  await expect(drawing(page)).toBeVisible()
  await expect(editor(page).locator(".squiggly-error")).toBeVisible()

  // From the problem to its place.
  await problemCount(page, "1 error").click()
  await page.keyboard.press("Escape")
  await editor(page).click()
  await page.keyboard.press("Control+Home")
  await problems(page)
    .getByRole("button", { name: /unknown variable: nonsense/ })
    .click()
  await page.keyboard.press("Home")
  await page.keyboard.press("Shift+End")
  await page.keyboard.press("Delete")
  await expect(lines(page)).not.toContainText("nonsense")
  await isBuilt(page)
  await expect(page.getByText("No problems")).toBeVisible()
  await expect(
    page.getByText("This preview is from before the error")
  ).toBeHidden()
})

test("loads a package from Typst's registry", async ({
  page,
  packageRequests,
}) => {
  await createProject(page, "Package", "Typst")
  await waitForEditor(page)
  await addLine(
    page,
    "- Another one",
    '#import "@preview/greet:1.2.3": greet\n#pagebreak()\n#greet("Ada")'
  )
  // Only a build with the package has a second page.
  await expect(drawing(page, 2)).toBeVisible({ timeout: 30_000 })
  await isBuilt(page)
  expect(packageRequests).toContain(
    "https://packages.typst.org/preview/greet-1.2.3.tar.gz"
  )
})

test.describe("the font for Chinese", () => {
  // The browser reports the wrong hash.
  test.use({ allowedErrors: [/integrity/] })
  test("comes from its site, and no other file is taken for it", async ({
    page,
    packageRequests,
  }) => {
    await createProject(page, "Font", "Typst")
    await waitForEditor(page)
    await addLine(page, "- Another one", "中文")
    await expect(problemCount(page, "1 error")).toBeVisible({
      timeout: 30_000,
    })
    await problemCount(page, "1 error").click()
    await expect(problems(page)).toContainText("Could not download the font")
    expect(packageRequests).toContain(cjkFont.url)
  })
})

test("sends the policies of the page and of Typst's worker", async ({
  request,
  page,
}) => {
  const policyOf = async (path: string) =>
    (await request.get(path)).headers()["content-security-policy"]
  expect(await policyOf("/")).toContain("default-src 'none'")
  expect(await policyOf("/")).not.toContain("unsafe-eval' ")
  const scripts: string[] = []
  page.on("worker", (worker) => scripts.push(new URL(worker.url()).pathname))
  await createProject(page, "Policy", "Typst")
  await isBuilt(page, { timeout: 30_000 })
  const typst = scripts.find((path) => path.includes("typst-worker"))!
  expect(await policyOf(typst)).toBe(
    "default-src 'none'; script-src 'unsafe-eval'; base-uri 'none'"
  )
})

test("says what to do after an engine crashed", async ({ page }) => {
  await createProject(page, "Failure", "LaTeX")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible()
  await addLine(page, "\\item Another one", "% fake-crash: x")
  await expect(page.getByText("Texyon stopped working")).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
  // The pages from before stay.
  await expect(drawing(page)).toBeVisible()
  // Without the preview, the problems say it and lead there.
  await fromMenu(page, "View", "Editor")
  await page
    .getByRole("region", { name: "Problems" })
    .getByRole("button", { name: "Build failed" })
    .click()
  await expect(drawing(page)).toBeInViewport()
  await goTo(page, "fake-crash")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.press("Delete")
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("Texyon stopped working")).toBeHidden()
  await isBuilt(page)
})

test("offers another engine after a failure, and switches when asked", async ({
  page,
}) => {
  await useEngines(page, "several")
  await createProject(page, "Offer", "LaTeX")
  await waitForEditor(page)
  const engine = (name: string) =>
    page.getByRole("banner").getByRole("button", { name })
  await expect(engine("Engine Texyon Approximate")).toBeVisible()
  await addLine(page, "\\item Another one", "% fake-crash: x")
  await expect(page.getByText("Texyon stopped working")).toBeVisible()
  await expect(engine("Engine Texyon Approximate")).toBeVisible()
  await page.getByRole("button", { name: "Use TeX Live" }).click()
  await expect(engine("Engine TeX Live Exact")).toBeVisible()

  // The choice is this device's, and stays.
  await page.waitForTimeout(500)
  await page.reload()
  await expect(engine("Engine TeX Live Exact")).toBeVisible()
  await menuItem(page, engine("Engine TeX Live"), "Project settings")
  await page.keyboard.press("Escape")
  await engine("Engine TeX Live").click()
  await expect(
    page.getByText("Project needs LuaLaTeX, TeX Live 2026")
  ).toBeVisible()
  await page.getByRole("menuitemradio", { name: "Automatic" }).click()
  await expect(engine("Engine Texyon Approximate")).toBeVisible()
})

test("names an approximate engine before its PDF is kept", async ({ page }) => {
  await useEngines(page, "approximate")
  await createProject(page, "Approximate", "LaTeX")
  await expect(
    page.getByText("No exact engine for LuaLaTeX, TeX Live 2026")
  ).toBeVisible()
  await expect(drawing(page)).toBeVisible()
  const click = () => fromMenu(page, "File", "Download PDF")
  await click()
  const ask = page.getByRole("alertdialog", {
    name: "This PDF is approximate",
  })
  await expect(ask).toContainText("only Texyon is available")
  await ask.getByRole("button", { name: "Cancel" }).click()
  await click()
  const { name } = await download(page, () =>
    ask.getByRole("button", { name: "Download PDF" }).click()
  )
  expect(name).toBe("Approximate.pdf")
  // Once is enough.
  await download(page, click)
})

test("takes the exact engine for the PDF without asking", async ({ page }) => {
  await useEngines(page, "several")
  await createProject(page, "Final", "LaTeX")
  await expect(drawing(page)).toBeVisible()
  await download(page, () => fromMenu(page, "File", "Download PDF"))
})

test("downloads the PDF from the preview, as the menu does", async ({
  page,
}) => {
  await createProject(page, "Button", "LaTeX")
  await expect(drawing(page)).toBeVisible()
  const button = page
    .getByRole("group", { name: "Page and zoom" })
    .getByRole("button", { name: "Download PDF" })
  const { name } = await download(page, () => button.click())
  expect(name).toBe("Button.pdf")
  // The focus stays, for the next one.
  await expect(button).toBeEnabled()
  await expect(button).toBeFocused()
})

test("says what is not installed, and that an engine did not start", async ({
  page,
  context,
}) => {
  await useEngines(page, "not-installed")
  await createProject(page, "Missing", "LaTeX")
  await expect(page.getByText("latexmk is not installed")).toBeVisible()
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible()

  const other = await context.newPage()
  await useEngines(other, "broken")
  await other.goto(page.url())
  await expect(other.getByText("No engine for LaTeX here")).toBeVisible()
  await expect(other.getByRole("button", { name: "Try again" })).toBeVisible()
  await waitForEditor(other)
})

test("says why there is no PDF, or that it has gaps", async ({ page }) => {
  await createProject(page, "Gaps", "LaTeX")
  await waitForEditor(page)
  await addLine(page, "\\item Another one", "% fake-error: broken")
  await expect(problemCount(page, "1 error")).toBeVisible()
  await download(page, () => fromMenu(page, "File", "Download PDF"))
  await expect(
    page.getByText("The PDF was made from a document with errors")
  ).toBeVisible()

  await createProject(page, "None", "Typst")
  await waitForEditor(page)
  await isBuilt(page, { timeout: 30_000 })
  await addLine(page, "- Another one", "#nonsense")
  await expect(problemCount(page, "1 error")).toBeVisible()
  await fromMenu(page, "File", "Download PDF")
  await expect(
    page.getByText("There is no PDF, because the document has errors")
  ).toBeVisible()
})

test("goes from a page to the text, and from the text to the page", async ({
  page,
}) => {
  await createProject(page, "Jump", "LaTeX")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible()
  const zoom = Number(
    (await page
      .getByRole("button", { name: /^Zoom: / })
      .textContent())!.replace("%", "")
  )
  // The fake prints line 17 at this height, in points.
  const y = 72 + 16.5 * 14
  const box = (await sheet(page, 1).boundingBox())!
  await page.mouse.click(box.x + 100, box.y + (y / 842) * box.height)
  await expect(editor(page).locator(".unitex-jump")).toBeVisible()
  await page.keyboard.press("End")
  await page.keyboard.type(" jumped")
  await expect(lines(page)).toContainText("{Introduction} jumped")
  expect(zoom).toBeGreaterThan(0)

  await fromMenu(page, "View", "Editor")
  await expect(drawing(page)).not.toBeInViewport()
  await page.keyboard.press("Alt+Enter")
  await goTo(page, "jumped")
  await page.keyboard.press("Alt+Enter")
  await expect(drawing(page)).toBeInViewport()
  // Typst cannot find places yet, so there is no command that does nothing.
  await createProject(page, "No jump", "Typst")
  await waitForEditor(page)
  await editor(page).locator(".view-line").first().click({ button: "right" })
  await expect(page.getByText("Command Palette")).toBeVisible()
  await expect(page.getByText("Show in preview")).toHaveCount(0)
})

test("builds when asked, with the button and the keys", async ({ page }) => {
  await createProject(page, "Now", "LaTeX")
  await waitForEditor(page)
  await addLine(page, "\\item Another one", "% fake-missing: thing")
  await expect(page.getByText("thing is not on the server")).toBeVisible()
  await goTo(page, "fake-missing")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.press("Delete")
  await page.waitForTimeout(300)
  // Nothing runs by itself after that, and the browser saves no page.
  await expect(page.getByText("thing is not on the server")).toBeVisible()
  await page.keyboard.press("Control+S")
  await isBuilt(page)
  await page.getByRole("button", { name: "Build now" }).click()
  await isBuilt(page)
})

test("says in the same words why there is no PDF, and no older page", async ({
  page,
}) => {
  await createProject(page, "Lacking", "LaTeX")
  await waitForEditor(page)
  await addLine(page, "\\item Another one", "% fake-missing: thing")
  const message = page.getByText("thing is not on the server")
  await expect(message).toHaveCount(1)
  await fromMenu(page, "File", "Download PDF")
  await expect(message).toHaveCount(2)
  await nameVersion(page, "Lacking")
  // Without a change since then, the history has no pages to show.
  await addLine(page, "\\item Another one", "And one more.")
  const title = page.getByText("thing is not on the server", { exact: true })
  const ofEditor = (await title.elementHandle())!
  await openHistory(page)
  await version(page, "Lacking").click()
  // The one of the history, and no longer the one of the preview.
  await expect
    .poll(() => ofEditor.evaluate((element) => element.isConnected))
    .toBe(false)
  await expect(title).toBeVisible()
  await page.keyboard.press("b")
  await expect(title).toBeVisible()
  await expect(page.getByText("Install it")).toHaveCount(0)
})

test.describe("offline", () => {
  test.use({ allowedErrors: [/./] })
  test("starts the engine when the connection is back", async ({
    page,
    context,
  }) => {
    await createProject(page, "Offline", "LaTeX")
    await waitForEditor(page)
    await page.getByRole("button", { name: "All projects" }).click()
    // The page is there, and what Typst needs is not.
    await context.route(/typst/, (route) => route.abort())
    await context.setOffline(true)
    await page.evaluate(() => 0)
    await page.getByRole("button", { name: "New project" }).click()
    await page.getByRole("textbox", { name: "Name" }).fill("No line")
    await page.getByRole("button", { name: "Typst" }).click()
    await page.getByRole("button", { name: "Create" }).click()
    await waitForEditor(page)
    await expect(
      page.getByText(/could not be loaded|No engine for Typst here/)
    ).toBeVisible({ timeout: 30_000 })
    await context.unroute(/typst/)
    await context.setOffline(false)
    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  })
})

import type { Page } from "@playwright/test"

import {
  choose,
  createProject,
  download,
  drawing,
  editor,
  goTo,
  isBuilt,
  lines,
  menuItem,
  problemCount,
  replaceAll,
  sheet,
  useEngines,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

// Everything here runs the real Texyon.
test.beforeEach(({ page }) => useEngines(page, "real"))

const article = (preamble: string, body: string) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`

const problems = (page: Page) =>
  page.getByRole("region", { name: "Problems" }).getByRole("list")

test("builds new projects exactly, and loads only what LaTeX needs", async ({
  page,
}) => {
  const loaded: string[] = []
  page.context().on("request", (request) => loaded.push(request.url()))
  await createProject(page, "Exact", "LaTeX")
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  await isBuilt(page)
  await expect(
    page
      .getByRole("banner")
      .getByRole("button", { name: "Engine Texyon Exact" })
  ).toBeVisible()
  // The bibliography too.
  await expect(page.getByText("No problems")).toBeVisible()
  expect(loaded.some((url) => /texyon_wasm.*\.wasm$/.test(url))).toBe(true)
  expect(loaded.some((url) => /typst.*\.wasm$/.test(url))).toBe(false)
})

test("shows an error of LaTeX where it is, and recovers", async ({ page }) => {
  await createProject(page, "Error", "LaTeX")
  await waitForEditor(page)
  await isBuilt(page, { timeout: 30_000 })
  await goTo(page, "Another one")
  await page.keyboard.press("Enter")
  await page.keyboard.insertText("\\nonsense")
  await expect(problemCount(page, /error/)).toBeVisible()
  await expect(editor(page).locator(".squiggly-error")).toBeVisible()
  await expect(drawing(page)).toBeVisible()

  await problemCount(page, /error/).click()
  await page.keyboard.press("Escape")
  await editor(page).click()
  await page.keyboard.press("Control+Home")
  await problems(page)
    .getByRole("button", { name: /nonsense|Undefined control sequence/ })
    .first()
    .click()
  await page.keyboard.press("Home")
  await page.keyboard.press("Shift+End")
  await page.keyboard.press("Delete")
  await expect(lines(page)).not.toContainText("nonsense")
  await isBuilt(page)
  await expect(page.getByText("No problems")).toBeVisible()
})

test("an endless loop ends when someone stops it", async ({ page }) => {
  const stop = page.getByRole("button", { name: "Stop building" })
  const endless = article("", "\\def\\x{\\x}\\x")
  await createProject(page, "Endless", "LaTeX")
  await waitForEditor(page)
  await isBuilt(page, { timeout: 30_000 })
  await replaceAll(page, endless)
  await stop.click()
  await expect(page.getByRole("button", { name: "Build now" })).toBeVisible()
  // The last good page stays.
  await expect(drawing(page)).toBeVisible()

  // Now there is none yet.
  await page.reload()
  await waitForEditor(page)
  await stop.click()
  await expect(page.getByText("You stopped the build")).toBeVisible()
  await replaceAll(page, article("", "Fixed"))
  await expect(drawing(page)).toBeVisible({ timeout: 15_000 })
  await isBuilt(page)
})

test("goes from Texyon's pages to the text, and back", async ({ page }) => {
  await createProject(page, "Jump", "LaTeX")
  await waitForEditor(page)
  await replaceAll(
    page,
    article(
      "",
      "First words.\n\\newpage\nSecond words.\n\\newpage\nThird words."
    )
  )
  await expect(page.getByText("of 3", { exact: true })).toBeAttached({
    timeout: 30_000,
  })
  await isBuilt(page)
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
  await page.keyboard.press("End")
  await page.keyboard.type(" jumped")
  await expect(lines(page)).toContainText("First words. jumped")
})

test.describe("packages of TeX Live", () => {
  test("come through the server of the page, once", async ({
    page,
    appServer,
  }) => {
    await createProject(page, "Package", "LaTeX")
    await waitForEditor(page)
    await replaceAll(page, article("\\usepackage{fontspec}", "With a package."))
    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
    await isBuilt(page, { timeout: 30_000 })
    const asked = () =>
      appServer.registryRequests.filter((url) => url === "/texlive2026.ttb")
        .length
    const before = asked()
    expect(before).toBeGreaterThan(1)
    await page.reload()
    await isBuilt(page, { timeout: 30_000 })
    expect(asked()).toBe(before)
  })

  test("are named when there are none", async ({ page }) => {
    await createProject(page, "Missing", "LaTeX")
    await waitForEditor(page)
    await isBuilt(page, { timeout: 30_000 })
    await replaceAll(page, article("\\usepackage{no-such-thing}", "Text"))
    await expect(problemCount(page, /error/)).toBeVisible()
    await expect(problems(page)).toContainText(
      "File `no-such-thing.sty' not found"
    )
  })

  test("are read in small parts, and from one file only", async ({
    request,
    appServer,
  }) => {
    const get = (path: string, range?: string) =>
      request.get(`/texlive-packages/${path}`, {
        headers: range ? { range } : {},
      })
    const before = appServer.registryRequests.length
    const name = "texlive2026.ttb"
    for (const range of [
      undefined,
      "bytes=0-",
      "bytes=-5",
      "bytes=9-8",
      "bytes=0-1,4-5",
      `bytes=0-${32 * 2 ** 20}`,
    ]) {
      expect((await get(name, range)).status(), range).toBe(404)
    }
    expect((await get("texlive2025.ttb", "bytes=0-65")).status()).toBe(404)
    expect((await get(`${name}/more`, "bytes=0-65")).status()).toBe(404)
    expect(appServer.registryRequests).toHaveLength(before)

    const part = await get(name, "bytes=10-14")
    expect(part.status()).toBe(206)
    expect(part.headers()["content-range"]).toBe("bytes 10-14/*")
    expect(await part.body()).toHaveLength(5)
    // Less than what was asked for: after the end of the file.
    expect((await get(name, "bytes=900000000-900000009")).status()).toBe(502)
  })
})

test("sends the policy of Texyon's two workers", async ({ request, page }) => {
  // The page does not see the second worker, only names it to the first.
  const named = new Set<string>()
  page.on("response", async (response) => {
    if (!response.url().endsWith(".js")) return
    const code = await response.text().catch(() => "")
    const names = code.match(/texyon-(?:worker|engine)-[\w-]+\.js/g) ?? []
    for (const name of names) named.add(name)
  })
  await createProject(page, "Policy", "LaTeX")
  await isBuilt(page, { timeout: 30_000 })
  const { origin } = new URL(page.url())
  expect(named.size).toBe(2)
  for (const name of named) {
    const policy = (await request.get(`/assets/${name}`)).headers()[
      "content-security-policy"
    ]
    expect(policy).toContain("script-src 'wasm-unsafe-eval'")
    expect(policy).toContain(
      `connect-src ${origin}/assets/ ${origin}/texlive-packages/;`
    )
  }
})

test("says when the pages lack something", async ({ page }) => {
  await createProject(page, "Gap", "LaTeX")
  await waitForEditor(page)
  const picture = "\\includegraphics{no-such-picture.png}"
  await replaceAll(page, article("\\usepackage{graphicx}", `Text ${picture}`))
  await expect(page.getByText("Some text may be missing here")).toBeVisible({
    timeout: 30_000,
  })
  await expect(problemCount(page, /error/)).toBeVisible()
})

test("calls Texyon approximate for a project that needs pdfLaTeX", async ({
  page,
}) => {
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "zip"),
    {
      name: "Old.zip",
      mimeType: "application/zip",
      buffer: zipOf({ "main.tex": article("", "A document from elsewhere.") }),
    }
  )
  await expect(
    page.getByText("No exact engine for pdfLaTeX, TeX Live 2026")
  ).toBeVisible()
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  const click = () => fromMenu(page, "File", "Download PDF")
  await click()
  const ask = page.getByRole("alertdialog", { name: "This PDF is approximate" })
  const pdf = await download(page, () =>
    ask.getByRole("button", { name: /Download/ }).click()
  )
  expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-")
})

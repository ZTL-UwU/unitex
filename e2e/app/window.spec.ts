import type { Page } from "@playwright/test"

import { findProblems } from "../accessibility.ts"
import {
  createProject,
  drawing,
  editor,
  file,
  isBuilt,
  lines,
  tab,
  waitForEditor,
} from "./app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

/** The names of the files loaded from now on, without their hashes. */
function watchLoads(page: Page): string[] {
  const loaded: string[] = []
  page.on("request", (request) => {
    const { pathname } = new URL(request.url())
    loaded.push(
      pathname
        .split("/")
        .at(-1)!
        .replace(/-[\w-]{8}(?=\.\w+$)/, "")
    )
  })
  return loaded
}

test("loads editor, engines and viewer only when they are needed", async ({
  page,
}) => {
  const loaded = watchLoads(page)
  await page.goto("/")
  await expect(page.getByText("No projects yet")).toBeVisible()
  await page.waitForLoadState("networkidle")
  const start = loaded.filter((name) => /\.(?:js|wasm|ttf|otf)$/.test(name))
  expect(start).toEqual(["index.js"])

  await createProject(page, "Paper", "Typst")
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  await waitForEditor(page)
  expect(loaded).toContain("typst_ts_web_compiler_bg.wasm")
  expect(loaded).toContain("editor.js")
  expect(loaded).not.toContain("pdf.js")
})

test("lists the licences of what it contains", async ({ page }) => {
  await page.goto("/")
  await fromMenu(page, "Help", "About unitex")
  const about = page.getByRole("dialog", { name: "About unitex" })
  await expect(about).toContainText(/Version \d+\.\d+\.\d+/)
  const notices = about.getByRole("region", { name: "Third-party software" })
  // In the page, in a worker, in the style sheet, and in no npm package.
  for (const name of [
    "monaco-editor",
    "@base-ui/react",
    "pdfjs-dist",
    "fflate",
    "yjs",
    "tw-animate-css",
    "typst 0.15.1",
    "Fonts for Typst",
    "geist-mono",
    "Texyon 0.4.0, the engine       AGPL-3.0-or-later",
  ]) {
    await expect(notices).toContainText(name)
  }
  // The licences of the engines ask for the source, exactly as used.
  for (const address of [
    /^https:\/\/github\.com\/ZTL-UwU\/unitex\/releases\/tag\/rtex-engine-\S+$/,
    /^https:\/\/github\.com\/ZTL-UwU\/unitex\/releases\/tag\/tex-engine-\S+$/,
    /^https:\/\/github\.com\/texyon-org\/texyon\/tree\/[0-9a-f]{40}$/,
  ]) {
    const link = notices.getByRole("link", { name: address })
    await expect(link).toBeInViewport()
    await expect(link).toHaveAttribute("href", address)
  }
  await page.keyboard.press("Escape")
  await expect(about).toBeHidden()
})

test("remembers the theme in every window", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await createProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  const background = () =>
    editor(page).evaluate((element) => getComputedStyle(element).color)
  const light = await background()
  await fromMenu(page, "View", "Dark")
  await expect.poll(background).not.toBe(light)
  await page.getByRole("button", { name: "All projects" }).click()
  await expect(page.locator("html")).toHaveClass("dark")
  await page.reload()
  await expect(page.locator("html")).toHaveClass("dark")
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true })

  test("starts with the pages, and loads the editor for the text", async ({
    page,
  }) => {
    const loaded = watchLoads(page)
    await createProject(page, "Paper", "Typst")
    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
    expect(loaded).not.toContain("editor.js")
    await page.getByRole("button", { name: "Editor" }).click()
    await waitForEditor(page)
    await expect(lines(page)).toContainText("Introduction")

    const { scrollWidth, clientWidth } = await page.evaluate(
      () => document.documentElement
    )
    expect(scrollWidth).toBe(clientWidth)

    await page.reload()
    await waitForEditor(page)

    // The files lie over the editor, until there is a file to write in.
    await page.getByRole("button", { name: "Preview" }).click()
    await page.getByRole("button", { name: "Show files" }).click()
    await page.getByRole("button", { name: "New file" }).click()
    const name = page.getByRole("textbox", { name: "New file" })
    await expect(name).toBeFocused()
    // Escape is about the name, and not about the files around it.
    await page.keyboard.press("Escape")
    await expect(name).toHaveCount(0)
    await expect(page.getByRole("tree")).toBeVisible()
    await page.getByRole("button", { name: "Close", exact: true }).click()
    await expect(page.getByRole("tree")).toBeHidden()
    await fromMenu(page, "File", "New file")
    await expect(name).toBeFocused()
    await name.fill("notes.typ")
    await page.keyboard.press("Enter")
    await expect(tab(page, "notes.typ")).toBeInViewport()
    await expect(page.getByRole("tree")).toBeHidden()
  })
})

test("works without a mouse", async ({ page }) => {
  const { keyboard } = page
  const focused = page.locator(":focus")
  const tabTo = async (name: string) => {
    for (let i = 0; i < 40; i++) {
      await keyboard.press("Tab")
      const label = await focused.evaluate(
        (element) => element.getAttribute("aria-label") ?? element.textContent
      )
      if (label?.trim() === name) return
    }
    throw new Error(`There is no way to ${name} with the Tab key`)
  }

  await page.goto("/")
  await expect(page.getByRole("button", { name: "New project" })).toBeVisible()
  await tabTo("New project")
  await keyboard.press("Enter")
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused()
  await keyboard.type("By hand")
  await keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: "By hand" })).toBeVisible()
  await waitForEditor(page)

  // The editor uses the Tab key itself, and F6 leads out of it.
  await editor(page).getByRole("textbox").first().focus()
  const files = page.getByRole("navigation", { name: "Files" })
  await expect(async () => {
    await keyboard.press("F6")
    await expect(files).toBeFocused({ timeout: 100 })
  }).toPass()
  await tabTo("New file")
  await keyboard.press("Enter")
  await expect(page.getByRole("textbox", { name: "New file" })).toBeFocused()
  await keyboard.type("notes.txt")
  await keyboard.press("Enter")
  await expect(tab(page, "notes.txt")).toHaveAttribute("aria-selected", "true")
  // Someone who made a file wants to write in it.
  await keyboard.type("Remember the milk")
  await expect(lines(page)).toContainText("Remember the milk")

  await file(page, /^main/).focus()
  await keyboard.press("Enter")
  await expect(tab(page, /^main/)).toHaveAttribute("aria-selected", "true")
  await keyboard.press("Control+S")
  await isBuilt(page)
})

for (const colorScheme of ["light", "dark"] as const) {
  test(`has no accessibility problems, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    const check = async (where: string) =>
      expect(await findProblems(page), where).toEqual([])

    await page.goto("/")
    await check("no projects")
    await page.getByRole("button", { name: "New project" }).click()
    await check("new project")
    await page.keyboard.press("Escape")
    await fromMenu(page, "Help", "About unitex")
    await check("about")
    await page.keyboard.press("Escape")

    await createProject(page, "Paper", "Typst")
    await waitForEditor(page)
    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
    await check("project")
    await page.getByRole("button", { name: "New file" }).click()
    await page.keyboard.type("main.typ")
    await expect(page.getByRole("tree").getByRole("alert")).toBeVisible()
    await check("new file")
    await page.keyboard.press("Escape")
    await fromMenu(page, "File", "Project settings")
    await check("settings")
    await page.keyboard.press("Escape")

    await page.getByRole("button", { name: "All projects" }).click()
    await expect(page.getByRole("link", { name: "Paper" })).toBeVisible()
    await check("projects")
  })
}

test.describe("when the editor does not load", () => {
  test.use({ allowedErrors: [/./] })

  test("says so and loads it when asked again", async ({ page }) => {
    let fail = true
    await page.route(/\/editor-[\w-]+\.js$/, (route) =>
      fail ? route.abort() : route.continue()
    )
    await createProject(page, "Paper", "Typst")
    await expect(page.getByText("The editor could not be loaded")).toBeVisible()
    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
    fail = false
    await page.getByRole("button", { name: "Try again" }).click()
    await waitForEditor(page)
    await expect(lines(page)).toContainText("Introduction")
  })
})

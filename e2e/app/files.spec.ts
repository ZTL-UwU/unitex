import type { Page } from "@playwright/test"

import {
  choose,
  createProject,
  download,
  drawing,
  editor,
  file,
  goTo,
  isBuilt,
  lines,
  menuItem,
  png,
  problemCount,
  replaceAll,
  tab,
  unzip,
  waitForEditor,
} from "./app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

async function newFile(page: Page, path: string) {
  await page.getByRole("button", { name: "New file" }).click()
  const dialog = page.getByRole("dialog", { name: "New file" })
  await dialog.getByRole("textbox", { name: "Path" }).fill(path)
  await dialog.getByRole("button", { name: "Create" }).click()
  return dialog
}

async function rename(page: Page, name: string, path: string) {
  await file(page, name).press("F2")
  const dialog = page.getByRole("dialog", { name: "Rename or move" })
  await dialog.getByRole("textbox", { name: "Path" }).fill(path)
  await dialog.getByRole("button", { name: "Save" }).click()
  return dialog
}

test("creates files and refuses bad names in plain words", async ({ page }) => {
  await createProject(page, "Files", "LaTeX")
  await waitForEditor(page)
  await expect(await newFile(page, "chapters/intro.tex")).toBeHidden()
  await expect(tab(page, "intro.tex")).toHaveAttribute("aria-selected", "true")
  await expect(file(page, "chapters")).toHaveAttribute("aria-expanded", "true")
  // The caret is in the new file, ready to type.
  await page.keyboard.type("First words")
  await expect(lines(page)).toHaveText("First words")

  for (const [path, why] of [
    ["", "Enter a name."],
    ["Main.tex", "The project already has main.tex."],
    ["chapters", "A file and a folder need different names."],
    ["../up.tex", "A name cannot be “.” or “..”."],
    ["aux.tex", "Windows or Git reserve this name."],
    ["what?.tex", "Names cannot contain"],
  ] as const) {
    const dialog = await newFile(page, path)
    await expect(dialog).toContainText(why)
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
  }

  // Another name can be typed right away, where the caret was.
  const dialog = await newFile(page, "aux.tex")
  await expect(dialog.getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Home")
  await page.keyboard.type("my-")
  // Coming back to the field does not select a part of it again.
  await page.keyboard.press("Tab")
  await dialog.getByRole("textbox").fill("sub/my-aux.tex")
  await expect(dialog.getByRole("textbox")).toHaveValue("sub/my-aux.tex")
  await page.keyboard.press("Enter")
  await expect(tab(page, "my-aux.tex")).toHaveAttribute("aria-selected", "true")
})

test("renames and moves an open file without losing its place", async ({
  page,
}) => {
  await createProject(page, "Rename", "Typst")
  await waitForEditor(page)
  await goTo(page, "= Introduction")
  await rename(page, "main.typ", "text/paper.typ")
  await expect(tab(page, "paper.typ")).toHaveAttribute("aria-selected", "true")
  await expect(file(page, "paper.typ")).toContainText("Main")
  // Back in the text, the caret is where it was.
  await editor(page).locator("textarea, .native-edit-context").first().focus()
  await page.keyboard.type(" kept")
  await expect(lines(page)).toContainText("Introduction kept")
  // `references.bib` was beside it, and is not any more.
  await expect(problemCount(page, "1 error")).toBeVisible({ timeout: 20_000 })
  await rename(page, "references.bib", "text/references.bib")
  await isBuilt(page)

  await rename(page, "text", "source")
  await expect(file(page, "source")).toHaveAttribute("aria-expanded", "true")
  await expect(file(page, "paper.typ")).toHaveAttribute(
    "title",
    "source/paper.typ"
  )
  await expect(await rename(page, "source", "source/deeper")).toContainText(
    "A folder cannot be moved into itself."
  )
})

test("deletes the open file, the main file and a folder", async ({ page }) => {
  await createProject(page, "Delete", "LaTeX")
  await waitForEditor(page)
  await newFile(page, "chapters/one.tex")
  await newFile(page, "chapters/two.tex")

  await file(page, "two.tex").press("Delete")
  const one = page.getByRole("alertdialog", { name: "Delete two.tex?" })
  await one.getByRole("button", { name: "Delete" }).click()
  await expect(tab(page, "two.tex")).toHaveCount(0)
  await expect(tab(page, "one.tex")).toHaveAttribute("aria-selected", "true")

  await file(page, "chapters").press("Delete")
  await page
    .getByRole("alertdialog", { name: "Delete the folder chapters?" })
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByRole("tab")).toHaveCount(1)
  await expect(tab(page, "main.tex")).toHaveAttribute("aria-selected", "true")

  await file(page, "main.tex").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Delete" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByText("No main file")).toBeVisible()
  await expect(page.getByText("No file open")).toBeVisible()

  // A new document takes its place by itself.
  await newFile(page, "paper.tex")
  await expect(file(page, "paper.tex")).toContainText("Main")
  await isBuilt(page)
})

test("builds from another main file", async ({ page }) => {
  await createProject(page, "Main", "LaTeX")
  await waitForEditor(page)
  await newFile(page, "slides.tex")
  await page.keyboard.insertText("A\n\\newpage\nB\n\\newpage\nC")
  await menuItem(
    page,
    file(page, "slides.tex").getByTitle("Actions for slides.tex"),
    "Set as main file"
  )
  await expect(file(page, "slides.tex")).toContainText("Main")
  await expect(page.getByText("/ 3")).toBeVisible()

  // The other way to do it, together with the compiler.
  await fromMenu(page, "File", "Project settings")
  const settings = page.getByRole("dialog", { name: "Project settings" })
  await settings.getByRole("combobox", { name: "Main file" }).click()
  // A list without groups has the space of our menus around its items.
  const first = page.getByRole("option").first()
  expect(
    await first.evaluate((item: HTMLElement) => [
      item.offsetLeft,
      item.offsetTop,
    ])
  ).toEqual([4, 4])
  await page.getByRole("option", { name: "main.tex" }).click()
  await settings.getByRole("combobox", { name: "Compiler" }).click()
  await page.getByRole("option", { name: "LuaLaTeX" }).click()
  await settings.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("/ 1")).toBeVisible()
  await expect(
    page.getByText("No exact engine for LuaLaTeX, TeX Live 2026")
  ).toBeVisible()
})

test("adds files, asks before it replaces, and shows pictures", async ({
  page,
}) => {
  await createProject(page, "Add", "Typst")
  await waitForEditor(page)
  const text = (name: string, content: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(content),
  })
  const add = (files: Parameters<typeof choose>[2]) =>
    choose(
      page,
      () => page.getByRole("button", { name: "Add files" }).click(),
      files
    )
  await add([
    { name: "dot.png", mimeType: "image/png", buffer: png },
    { name: "raw.bin", mimeType: "", buffer: Buffer.from([0, 1, 255]) },
  ])
  await expect(page.getByRole("img", { name: "Image dot.png" })).toBeVisible()
  await file(page, "raw.bin").click()
  await expect(page.getByText("This file is not text")).toBeVisible()
  const raw = await download(page, () =>
    page.getByRole("button", { name: "Download", exact: true }).click()
  )
  expect([...raw.content]).toEqual([0, 1, 255])

  // The picture can be used at once.
  await tab(page, "main.typ").click()
  await goTo(page, "- Another one")
  await page.keyboard.insertText('\n#image("dot.png")')
  await isBuilt(page, { timeout: 20_000 })

  await add([text("references.bib", "% new"), text("notes.txt", "n")])
  const ask = page.getByRole("alertdialog", { name: "Replace references.bib?" })
  await ask.getByRole("button", { name: "Keep existing" }).click()
  await expect(tab(page, "notes.txt")).toHaveAttribute("aria-selected", "true")
  await file(page, "references.bib").click()
  await expect(lines(page)).toContainText("knuth1984")

  await add([text("references.bib", "% new")])
  await ask.getByRole("button", { name: "Replace" }).click()
  await expect(lines(page)).toHaveText("% new")
})

test("shows the pages of a PDF in the project", async ({ page }) => {
  await createProject(page, "Pdf", "Typst")
  await isBuilt(page, { timeout: 30_000 })
  const { content } = await download(page, () =>
    fromMenu(page, "File", "Download PDF")
  )
  await choose(
    page,
    () => page.getByRole("button", { name: "Add files" }).click(),
    { name: "plot.pdf", mimeType: "application/pdf", buffer: content }
  )
  await expect(tab(page, "plot.pdf")).toHaveAttribute("aria-selected", "true")
  await expect(
    page.getByRole("main").getByRole("group", { name: "Page 1" })
  ).toBeVisible()
  await expect(page.getByRole("main").locator("canvas").first()).toBeVisible()
})

test("undoes in each file what was typed there, also after other tabs", async ({
  page,
}) => {
  await createProject(page, "Undo", "Typst")
  await waitForEditor(page)
  await goTo(page, "= Introduction")
  await page.keyboard.type(" ABC")
  await file(page, "references.bib").click()
  await goTo(page, "year")
  await page.keyboard.type(" XYZ")
  await expect(lines(page)).toContainText("XYZ")

  await tab(page, "main.typ").click()
  await expect(lines(page)).toContainText("Introduction ABC")
  await page.keyboard.press("Control+Z")
  await expect(lines(page)).not.toContainText("ABC")
  await page.keyboard.press("Control+Shift+Z")
  await expect(lines(page)).toContainText("Introduction ABC")

  // Closing the tab does not forget it either.
  await tab(page, "references.bib").click()
  await page.getByTitle("Close references.bib").click()
  await file(page, "references.bib").click()
  await expect(lines(page)).toContainText("XYZ")
  await page.keyboard.press("Control+Z")
  await expect(lines(page)).not.toContainText("XYZ")
})

test("keeps every file as it is in the editor", async ({ page }) => {
  await createProject(page, "Same", "LaTeX")
  await waitForEditor(page)
  const text = "ä 文 𝒳 \\\\\n\n% end \n"
  await replaceAll(page, text)
  await expect(drawing(page)).toBeVisible()
  const zip = await download(page, () =>
    fromMenu(page, "File", "Download project")
  )
  const files = unzip(zip.content)
  expect(Buffer.from(files["main.tex"]!).toString()).toBe(text)
})

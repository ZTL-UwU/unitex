import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Page } from "@playwright/test"

import {
  choose,
  createProject,
  download,
  dragFromComputer,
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

/** Where a new file, or one with another name, gets it. */
const newName = (page: Page) =>
  page.getByRole("tree").getByRole("textbox", { name: "New file" })
const otherName = (page: Page) =>
  page.getByRole("tree").getByRole("textbox", { name: "Rename or move" })

/** In the folder of the open file, or of what has the focus in the tree. */
async function newFile(page: Page, path: string) {
  await page.getByRole("button", { name: "New file" }).click()
  await expect(newName(page)).toBeFocused()
  await newName(page).fill(path)
  await page.keyboard.press("Enter")
}

async function rename(page: Page, name: string, path: string) {
  await file(page, name).press("F2")
  await expect(otherName(page)).toBeFocused()
  await otherName(page).fill(path)
  await page.keyboard.press("Enter")
}

const rowNames = (page: Page) =>
  page
    .getByRole("treeitem")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("title")))

test("creates files and refuses bad names in plain words", async ({ page }) => {
  await createProject(page, "Files", "LaTeX")
  await waitForEditor(page)
  await newFile(page, "chapters/intro.tex")
  await expect(newName(page)).toHaveCount(0)
  await expect(tab(page, "intro.tex")).toHaveAttribute("aria-selected", "true")
  await expect(file(page, "intro.tex")).toHaveAttribute("aria-selected", "true")
  await expect(file(page, "chapters")).toHaveAttribute("aria-expanded", "true")
  // The caret is in the new file, ready to type.
  await page.keyboard.type("First words")
  await expect(lines(page)).toHaveText("First words")

  await file(page, "main.tex").focus()
  const below = file(page, "main.tex")
  await page.getByRole("button", { name: "New file" }).click()
  const place = await below.boundingBox()
  // Nobody is told off before they typed anything.
  await expect(page.getByRole("tree").getByRole("alert")).toHaveCount(0)
  for (const [path, why] of [
    ["Main.tex", "The project already has main.tex."],
    ["chapters", "A file and a folder need different names."],
    ["../up.tex", "A name cannot be “.” or “..”."],
    ["aux.tex", "Windows or Git reserve this name."],
    ["what?.tex", "Names cannot contain"],
  ] as const) {
    await newName(page).fill(path)
    await expect(page.getByRole("tree").getByRole("alert")).toContainText(why)
    await page.keyboard.press("Enter")
    await expect(newName(page)).toBeFocused()
    await expect(newName(page)).toHaveValue(path)
  }
  expect(await below.boundingBox()).toEqual(place)
  await newName(page).fill("")
  await expect(newName(page)).toHaveAccessibleDescription("")
  await page.keyboard.press("Enter")
  await expect(newName(page)).toHaveAccessibleDescription(/^Enter a name\./)

  // There is more to come after a dot, so nothing blinks while someone types.
  await newName(page).fill("notes.")
  await expect(newName(page)).toHaveAccessibleDescription("")
  await page.keyboard.press("Enter")
  await expect(newName(page)).toHaveAccessibleDescription(/end with a dot/)
  await page.keyboard.type("tex")
  await expect(newName(page)).toHaveAccessibleDescription("")
  // The keys of the tree are letters and arrows of the name here.
  await page.keyboard.press("Home")
  await page.keyboard.type("my m")
  await page.keyboard.press("Delete")
  await page.keyboard.press("Enter")
  await expect(tab(page, "my motes.tex")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  expect(await rowNames(page)).toEqual([
    "chapters",
    "chapters/intro.tex",
    "main.tex",
    "my motes.tex",
    "references.bib",
  ])
})

test("asks for a name in the folder that the file is for", async ({ page }) => {
  await createProject(page, "Folders", "LaTeX")
  await waitForEditor(page)
  await newFile(page, "chapters/one.tex")
  await file(page, "chapters").click()
  await expect(file(page, "one.tex")).toHaveCount(0)

  // Escape leaves everything as it was, and the focus in the tree.
  await menuItem(
    page,
    file(page, "chapters").getByTitle(/^Actions/),
    "New file"
  )
  await expect(newName(page)).toBeFocused()
  const row = page.getByRole("treeitem").filter({
    has: page.getByRole("textbox"),
  })
  await expect(row).toHaveAttribute("aria-level", "2")
  await page.keyboard.type("draft.tex")
  await page.keyboard.press("Escape")
  await expect(newName(page)).toHaveCount(0)
  await expect(file(page, "chapters")).toBeFocused()

  // An input method has an Enter of its own.
  await fromMenu(page, "File", "New file")
  await expect(newName(page)).toBeFocused()
  await newName(page).dispatchEvent("keydown", {
    key: "Enter",
    isComposing: true,
  })
  await expect(newName(page)).toHaveAccessibleDescription("")
  await page.keyboard.type("two.tex")
  await page.keyboard.press("Enter")
  await expect(tab(page, "two.tex")).toHaveAttribute("aria-selected", "true")

  // Beside the file whose menu it is.
  await file(page, "main.tex").click({ button: "right" })
  await page.getByRole("menuitem", { name: "New file" }).click()
  await expect(newName(page)).toBeFocused()
  await expect(row).toHaveAttribute("aria-level", "1")
  await page.keyboard.press("Escape")
  await expect(file(page, "main.tex")).toBeFocused()

  // The files open for it if they are hidden.
  await page.getByRole("button", { name: "Hide files" }).click()
  await fromMenu(page, "File", "New file")
  await expect(newName(page)).toBeFocused()
  await expect(newName(page)).toBeInViewport({ ratio: 1 })
  await page.keyboard.type("three.tex")
  await page.keyboard.press("Enter")
  await expect(tab(page, "three.tex")).toHaveAttribute("aria-selected", "true")

  expect(await rowNames(page)).toEqual([
    "chapters",
    "chapters/one.tex",
    "chapters/two.tex",
    "main.tex",
    "references.bib",
    "three.tex",
  ])
})

test("creates a file when someone goes on with something else", async ({
  page,
}) => {
  await createProject(page, "Elsewhere", "LaTeX")
  await waitForEditor(page)
  const start = async (name: string) => {
    await page.getByRole("button", { name: "New file" }).click()
    await expect(newName(page)).toBeFocused()
    await page.keyboard.type(name)
  }

  // Without a name, there is nothing to create. The click still counts.
  await start("")
  await file(page, "references.bib").click()
  await expect(newName(page)).toHaveCount(0)
  await expect(tab(page, "references.bib")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  // Nor with a name that it cannot have.
  await start("main.tex")
  await lines(page).click()
  await expect(newName(page)).toHaveCount(0)
  await expect(page.getByRole("treeitem")).toHaveCount(2)

  await start("zz.tex")
  await lines(page).click()
  await expect(newName(page)).toHaveCount(0)
  await expect(file(page, "zz.tex")).toHaveCount(1)
  // They stay where they went.
  await expect(tab(page, "references.bib")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await start("a/b.tex")
  await file(page, "main.tex").click()
  await expect(file(page, "b.tex")).toHaveCount(1)
  await expect(tab(page, "main.tex")).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("treeitem")).toHaveCount(5)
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
  await expect(file(page, "source")).toBeFocused()
  await rename(page, "source", "source/deeper")
  await expect(otherName(page)).toHaveAccessibleDescription(
    "A folder cannot be moved into itself."
  )
  await page.keyboard.press("Escape")

  // Only the name is selected, and not what kind of file it is.
  await file(page, "paper.typ").press("F2")
  await expect(otherName(page)).toHaveValue("source/paper.typ")
  await page.keyboard.type("essay")
  await page.keyboard.press("Enter")
  await expect(file(page, "essay.typ")).toBeFocused()
  await expect(tab(page, "essay.typ")).toHaveAttribute("aria-selected", "true")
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

  // The button of an empty project, with the files hidden.
  await file(page, "references.bib").press("Delete")
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click()
  await page.getByRole("button", { name: "Hide files" }).click()
  const button = page
    .getByRole("main")
    .getByRole("button", { name: "New file" })
  await button.click()
  await expect(newName(page)).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("navigation", { name: "Files" })).toBeFocused()

  // A new document takes its place by itself.
  await button.click()
  await expect(newName(page)).toBeFocused()
  await page.keyboard.type("paper.tex")
  await page.keyboard.press("Enter")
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
  await page.getByRole("option", { name: "XeLaTeX" }).click()
  await settings.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("/ 1")).toBeVisible()
  await expect(
    page.getByText("No exact engine for XeLaTeX, TeX Live 2026")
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

test("adds files and folders that are dropped on the tree", async ({
  page,
}, testInfo) => {
  await createProject(page, "Drop", "Typst")
  await waitForEditor(page)
  await newFile(page, "chapters/one.typ")
  await file(page, "chapters").click()

  const dot = testInfo.outputPath("dot.png")
  const plots = testInfo.outputPath("plots")
  await mkdir(join(plots, "raw"), { recursive: true })
  await mkdir(join(plots, ".git"))
  await writeFile(dot, png)
  await writeFile(join(plots, "raw", "a.csv"), "1,2")
  await writeFile(join(plots, ".git", "config"), "")

  await dragFromComputer(page, file(page, "chapters"), [dot])
  await expect(tab(page, "dot.png")).toHaveAttribute("aria-selected", "true")
  // The empty space is the project's own folder.
  await dragFromComputer(page, page.getByRole("tree"), [plots])
  await expect(tab(page, "a.csv")).toHaveAttribute("aria-selected", "true")
  const all = [
    "chapters",
    "chapters/dot.png",
    "chapters/one.typ",
    "plots",
    "plots/raw",
    "plots/raw/a.csv",
    "main.typ",
    "references.bib",
  ]
  expect(await rowNames(page)).toEqual(all)

  // A file is in its folder, and the button's question comes here too.
  await dragFromComputer(page, file(page, "one.typ"), [dot])
  await page
    .getByRole("alertdialog", { name: "Replace chapters/dot.png?" })
    .getByRole("button", { name: "Replace" })
    .click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)

  await expect(tab(page, "dot.png")).toHaveAttribute("aria-selected", "true")
  await tab(page, "main.typ").click()

  // Beside the tree, nothing happens, and the app stays open.
  const url = page.url()
  for (const place of [
    page.getByRole("tablist").first(),
    page.getByText("Drop").first(),
  ]) {
    expect(await dragFromComputer(page, place, [dot])).toBe("none")
  }
  // Monaco takes it, and has no use for it.
  expect(await dragFromComputer(page, editor(page), [dot])).not.toBeNull()
  expect(page.url()).toBe(url)
  expect(await rowNames(page)).toEqual(all)
})

test("adds one drop after the other, and what can be read of it", async ({
  page,
}, testInfo) => {
  await createProject(page, "Drops", "Typst")
  await waitForEditor(page)
  await newFile(page, "a/one.typ")
  const path = (name: string) => testInfo.outputPath(name)
  // Both before the first one has asked anything.
  await page.getByRole("tree").evaluate((tree) => {
    for (const names of [
      ["references.bib", "extra1"],
      ["main.typ", "extra2"],
    ]) {
      const dataTransfer = new DataTransfer()
      for (const name of names) dataTransfer.items.add(new File(["new"], name))
      tree.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }))
    }
  })
  for (const name of ["references.bib", "main.typ"]) {
    await page
      .getByRole("alertdialog", { name: `Replace ${name}?` })
      .getByRole("button", { name: "Keep existing" })
      .click()
  }
  await expect(file(page, "extra1")).toHaveCount(1)
  await expect(file(page, "extra2")).toHaveCount(1)
  await expect(page.getByRole("alertdialog")).toHaveCount(0)

  // Git's own files are not even mentioned.
  for (const folder of [".git", "plots/.GIT"]) {
    await mkdir(path(folder), { recursive: true })
    await writeFile(path(`${folder}/config`), "")
  }
  await writeFile(path("plots/good.csv"), "1,2")
  // Chromium reads an empty file without asking.
  await writeFile(path("plots/secret.csv"), "3,4")
  await chmod(path("plots/secret.csv"), 0)
  const dropped = [path(".git"), path("plots")]
  expect(await dragFromComputer(page, file(page, "one.typ"), dropped)).toBe(
    "copy"
  )
  const report = page.getByRole("dialog", { name: "Some files were not added" })
  await expect(report.getByRole("listitem")).toHaveText([
    /^a\/plots\/secret\.csv.*Could not be read$/,
  ])
  await report.getByRole("button", { name: "Close" }).click()
  await expect(tab(page, "good.csv")).toHaveAttribute("aria-selected", "true")
})

test("moves files and folders by dragging them", async ({ page }) => {
  await createProject(page, "Drag", "Typst")
  await waitForEditor(page)
  await newFile(page, "a/x/one.typ")
  await file(page, "main.typ").focus()
  await newFile(page, "other/two.typ")
  const over = async (row: string) => {
    await file(page, row).hover()
    // Firefox and Chromium start with the second move.
    await file(page, row).hover({ position: { x: 40, y: 10 } })
  }
  const highlighted = () =>
    page
      .locator('[role="treeitem"].ring-2')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("title")))

  await tab(page, "main.typ").click()
  await file(page, "main.typ").dragTo(file(page, "one.typ"))
  await expect(file(page, "main.typ")).toHaveAttribute("title", "a/x/main.typ")
  await expect(file(page, "main.typ")).toBeFocused()
  await expect(file(page, "main.typ")).toContainText("Main")
  await expect(tab(page, "main.typ")).toHaveAttribute("aria-selected", "true")

  // Not once more by a row of another window.
  const isTaken = await page.getByRole("tree").evaluate((tree) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData("application/x-unitex-row", "")
    const init = { bubbles: true, cancelable: true, dataTransfer }
    return !tree.dispatchEvent(new DragEvent("dragover", init))
  })
  expect(isTaken).toBe(false)

  // A closed folder opens under the pointer, and closes if nothing drops there.
  await file(page, "other").click()
  await over("references.bib")
  await page.mouse.down()
  await over("other")
  expect(await highlighted()).toEqual(["other"])
  await expect(file(page, "other")).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Escape")
  await expect(file(page, "other")).toHaveAttribute("aria-expanded", "false")
  await expect.poll(highlighted).toEqual([])
  await page.mouse.up()
  await expect(file(page, "references.bib")).toHaveAttribute("aria-level", "1")

  // Not into itself, nor where it is.
  await file(page, /^a$/).dragTo(file(page, /^x$/))
  await file(page, /^x$/).dragTo(file(page, /^a$/))
  await expect(file(page, /^x$/)).toHaveAttribute("title", "a/x")
  await file(page, /^x$/).dragTo(page.getByRole("tree"))
  await expect(file(page, /^x$/)).toHaveAttribute("title", "x")
  await expect(file(page, /^x$/)).toHaveAttribute("aria-expanded", "true")

  // A name that someone was typing is used when they drag something else.
  await file(page, "one.typ").press("F2")
  await otherName(page).fill("x/first.typ")
  await file(page, "main.typ").dragTo(file(page, /^other$/))
  await expect(file(page, "main.typ")).toHaveAttribute(
    "title",
    "other/main.typ"
  )
  await expect(otherName(page)).toHaveCount(0)
  await expect(file(page, "first.typ")).toHaveCount(1)

  // In the words of renaming.
  await file(page, "references.bib").focus()
  await newFile(page, "x/references.bib")
  await page
    .locator('[data-row="references.bib"]')
    .dragTo(page.locator('[data-row="x"]'))
  await expect(page.getByText("references.bib was not moved")).toBeVisible()
  await expect(
    page.getByText("The project already has x/references.bib.")
  ).toBeVisible()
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

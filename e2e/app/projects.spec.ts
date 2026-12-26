import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type { Page } from "@playwright/test"

import {
  choose,
  createProject,
  download,
  drawing,
  file,
  goTo,
  isBuilt,
  lines,
  menuItem,
  png,
  tab,
  unzip,
  useEngines,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test } from "./server.ts"

for (const [language, main, title] of [
  ["Typst", "main.typ", "= Introduction"],
  ["LaTeX", "main.tex", "\\section{Introduction}"],
] as const) {
  test(`creates, edits, previews and exports a ${language} project`, async ({
    page,
  }) => {
    await useEngines(page, "real")
    await createProject(page, "Short paper", language)
    await expect(page).toHaveTitle("Short paper – unitex")
    await expect(page).toHaveURL(/\/projects\/[\w-]{36}$/)
    await waitForEditor(page)
    await expect(tab(page, main)).toHaveAttribute("aria-selected", "true")

    await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
    await isBuilt(page)
    await expect.poll(() => picture(page, "")).not.toBe("")
    const before = await picture(page)

    await goTo(page, title)
    await page.keyboard.type(" to flying")
    await expect(lines(page)).toContainText("Introduction")
    await expect
      .poll(() => picture(page, before), { timeout: 10_000 })
      .not.toBe(before)
    await isBuilt(page)

    const pdf = await download(page, async () => {
      await fromMenu(page, "File", "Download PDF")
      if (language === "LaTeX") {
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: "Download PDF" })
          .click()
      }
    })
    expect(pdf.name).toBe("Short paper.pdf")
    expect(pdf.content.subarray(0, 5).toString()).toBe("%PDF-")
    expect(pdf.content.toString("latin1")).toContain("%%EOF")

    const zip = await download(page, () =>
      fromMenu(page, "File", "Download project")
    )
    expect(zip.name).toBe("Short paper.zip")
    const files = unzip(zip.content)
    expect(Object.keys(files).sort()).toEqual([main, "references.bib"])
    expect(Buffer.from(files[main]!).toString()).toContain("to flying")
  })
}

const picture = (page: Page, before?: string) =>
  drawing(page)
    .screenshot()
    .then(
      (image) => image.toString("base64"),
      // The viewer was just putting a new drawing in its place.
      () => before
    )

test("shows projects, newest first, and renames and deletes them", async ({
  page,
}) => {
  await createProject(page, "Older", "Typst")
  await createProject(page, "Newer", "LaTeX")
  await page.getByRole("button", { name: "All projects" }).click()
  const links = page.getByRole("list", { name: "Projects" }).getByRole("link")
  await expect(links).toHaveText(["Newer", "Older"])

  const actions = (name: string) =>
    page.getByRole("button", { name: `Actions for ${name}` })
  await menuItem(page, actions("Older"), "Rename")
  const name = page.getByRole("textbox", { name: "Name" })
  await expect(name).toHaveValue("Older")
  await name.fill(" ")
  await page.getByRole("button", { name: "Rename" }).click()
  await expect(page.getByText("Enter a name.")).toBeVisible()
  await name.fill("Thesis")
  await page.keyboard.press("Enter")
  await expect(links).toHaveText(["Newer", "Thesis"])

  await menuItem(page, actions("Newer"), "Delete")
  const dialog = page.getByRole("alertdialog", { name: "Delete Newer?" })
  await expect(dialog).toContainText("There is no other copy")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(links).toHaveCount(2)
  await menuItem(page, actions("Newer"), "Delete")
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect(links).toHaveText(["Thesis"])

  await page.reload()
  await expect(links).toHaveText(["Thesis"])
  await links.click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Thesis")
  await page.goBack()
  await expect(links).toHaveText(["Thesis"])
})

test("searches once there are more projects than fit a glance", async ({
  page,
}) => {
  const search = page.getByRole("textbox", { name: "Search projects" })
  const links = page.getByRole("list", { name: "Projects" }).getByRole("link")
  const names = ["Thesis", "Lab notes", "Reading notes", "Poster", "Talk", "CV"]
  for (const name of names) await createProject(page, name, "Typst")
  await page.goto("/")
  await search.fill("NOTES")
  await expect(links).toHaveText(["Reading notes", "Lab notes"])
  await search.fill("nothing")
  await expect(page.getByText("No project is called “nothing”")).toBeVisible()
  await page.getByRole("button", { name: "Clear search" }).click()
  await expect(links).toHaveCount(names.length)
})

test("does not delete a project that another window has open", async ({
  page,
  context,
}) => {
  await createProject(page, "In use", "LaTeX")
  const list = await context.newPage()
  await list.goto("/")
  const remove = async () => {
    await menuItem(
      list,
      list.getByRole("button", { name: "Actions for In use" }),
      "Delete"
    )
    await list
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete" })
      .click()
  }
  await remove()
  await expect(list.getByText("In use is open in another window")).toBeVisible()
  await page.close()
  await remove()
  await expect(list.getByText("No projects yet")).toBeVisible()
})

const paper = {
  "main.typ": '#image("figures/dot.png")\n#include "chapters/one.typ"\n',
  "chapters/one.typ": "= One\nWörter, λόγος\n",
  "figures/dot.png": new Uint8Array(png),
  "data/raw.bin": new Uint8Array([0, 255, 1, 254]),
}

test("gives back the same files that it imported from a zip", async ({
  page,
}) => {
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    { name: "paper.zip", mimeType: "application/zip", buffer: zipOf(paper) }
  )
  const report = page.getByRole("dialog", { name: "paper was imported" })
  await expect(report).toContainText("1 file is not UTF-8 text")
  await expect(report).toContainText("data/raw.bin")
  await report.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("paper")
  await expect(tab(page, "main.typ")).toBeVisible()
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  const zip = await download(page, () =>
    fromMenu(page, "File", "Download project")
  )
  expect(unzip(zip.content)).toEqual(unzip(zipOf(paper)))

  // And the same from the list, without opening it.
  await page.getByRole("button", { name: "All projects" }).click()
  const again = await download(page, () =>
    menuItem(
      page,
      page.getByRole("button", { name: "Actions for paper" }),
      "Download"
    )
  )
  expect(unzip(again.content)).toEqual(unzip(zipOf(paper)))
})

test("imports a folder, and says what it left out", async ({ page }) => {
  const parent = await mkdtemp(join(tmpdir(), "unitex-import-"))
  const files = {
    ...paper,
    "CON.txt": "Windows cannot have this",
    ".git/config": "[core]",
  }
  for (const [path, content] of Object.entries(files)) {
    const target = join(parent, "my-paper", path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  await page.goto("/")
  await choose(
    page,
    () =>
      menuItem(page, page.getByRole("button", { name: "Import" }), "Folder"),
    join(parent, "my-paper")
  )
  const report = page.getByRole("dialog", { name: "my-paper was imported" })
  await expect(report).toContainText("1 file was left out")
  await expect(report).toContainText("CON.txt")
  await expect(report).toContainText("Windows or Git reserve this name")
  await report.getByRole("button", { name: "Close" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("my-paper")
  await expect(file(page, "chapters")).toBeVisible()
  await expect(file(page, "main.typ")).toContainText("Main")
  await expect(page.getByText(".git")).toHaveCount(0)
  await rm(parent, { recursive: true })
})

test("takes the files out of the folder that GitHub puts around them", async ({
  page,
}) => {
  await page.goto("/")
  const inside = Object.fromEntries(
    Object.entries(paper).map(([path, data]) => [`paper-main/${path}`, data])
  )
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    {
      name: "paper-main.zip",
      mimeType: "application/zip",
      buffer: zipOf(inside),
    }
  )
  await page.getByRole("button", { name: "Close" }).click()
  await expect(file(page, "main.typ")).toBeVisible()
})

for (const [what, buffer, why] of [
  ["not a zip", Buffer.from("hello"), "This is not a zip file."],
  [
    "a zip without a document",
    zipOf({ "notes.txt": "hello" }),
    "It has no LaTeX or Typst file to build.",
  ],
] as const) {
  test(`does not import ${what}`, async ({ page }) => {
    await page.goto("/")
    await choose(
      page,
      () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
      { name: "x.zip", mimeType: "application/zip", buffer }
    )
    await expect(page.getByText("Nothing was imported")).toBeVisible()
    await expect(page.getByText(why)).toBeVisible()
    await expect(page.getByText("No projects yet")).toBeVisible()
  })
}

test("says so when there is no such project or page", async ({ page }) => {
  await page.goto("/projects/0b0e7a52-6b0f-4c63-9b0a-0d1f3a2b4c5d")
  await expect(
    page.getByText("This project is not in this browser")
  ).toBeVisible()
  await page.goto("/projects/nonsense")
  await expect(
    page.getByText("This project is not in this browser")
  ).toBeVisible()
  await page.goto("/nowhere")
  await expect(page.getByText("There is nothing at this address")).toBeVisible()
  await page.getByRole("button", { name: "All projects" }).click()
  await expect(page.getByText("No projects yet")).toBeVisible()
})

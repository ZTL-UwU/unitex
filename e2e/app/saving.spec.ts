import type { Page } from "@playwright/test"

import {
  choose,
  createProject,
  download,
  editor,
  file,
  goTo,
  lines,
  tab,
  unzip,
  waitForEditor,
} from "./app.ts"
import { expect, test } from "./server.ts"

test("keeps text, tabs, caret and panels over a reload", async ({ page }) => {
  await createProject(page, "Reload", "LaTeX")
  await waitForEditor(page)
  await file(page, "references.bib").click()
  await tab(page, "main.tex").click()
  await goTo(page, "\\item Another one")
  await page.keyboard.type(" kept")
  await page.getByRole("button", { name: "Hide files" }).click()
  await page.getByRole("button", { name: "Show problems" }).last().click()
  // As long as people are told that it takes.
  await page.waitForTimeout(1000)
  await page.reload()

  await waitForEditor(page)
  await expect(page.getByRole("tab")).toHaveCount(2)
  await expect(tab(page, "main.tex")).toHaveAttribute("aria-selected", "true")
  await expect(lines(page)).toContainText("Another one kept")
  await expect(page.getByRole("button", { name: "Show files" })).toBeVisible()
  await expect(page.getByText("No problems")).toBeInViewport()
  await editor(page).locator(".native-edit-context, textarea").first().focus()
  await page.keyboard.type(" here")
  await expect(lines(page)).toContainText("Another one kept here")
})

test("keeps the last words when the window closes at once", async ({
  page,
  context,
}) => {
  await createProject(page, "Close", "LaTeX")
  await waitForEditor(page)
  const url = page.url()
  await goTo(page, "\\item Another one")
  await page.keyboard.type(" last words")
  await page.close({ runBeforeUnload: true })
  const next = await context.newPage()
  await next.goto(url)
  await waitForEditor(next)
  await expect(lines(next)).toContainText("last words")
})

test("keeps two windows with one project the same", async ({
  page,
  context,
}) => {
  await createProject(page, "Twice", "LaTeX")
  await waitForEditor(page)
  const other = await context.newPage()
  await other.goto(page.url())
  await waitForEditor(other)

  // Both type at the same time, in different places.
  await goTo(page, "\\section{Introduction}")
  await goTo(other, "\\section{Results}")
  await Promise.all([
    page.keyboard.type(" first window", { delay: 10 }),
    other.keyboard.type(" second window", { delay: 10 }),
  ])
  for (const window of [page, other]) {
    await expect(lines(window)).toContainText("Introduction} first window")
    await expect(lines(window)).toContainText("Results} second window")
  }
  // Each takes back only its own.
  await page.keyboard.press("Control+Z")
  await expect(lines(other)).not.toContainText("first window")
  await expect(lines(other)).toContainText("second window")

  // What the first stored is all there, also for a third one.
  await page.keyboard.type(" again")
  await expect(lines(other)).toContainText("again")
  await other.close()
  await page.close()
  const third = await context.newPage()
  await third.goto(page.url())
  await waitForEditor(third)
  await expect(lines(third)).toContainText("again")
  await expect(lines(third)).toContainText("second window")
})

test("keeps the name that someone types while others change the files", async ({
  page,
  context,
}) => {
  await createProject(page, "Naming", "LaTeX")
  await waitForEditor(page)
  const name = (page: Page, label = "New file") =>
    page.getByRole("tree").getByRole("textbox", { name: label })
  const addFile = async (page: Page, path: string) => {
    await page.getByRole("button", { name: "New file" }).click()
    await name(page).fill(path)
  }
  await addFile(page, "text/one.tex")
  await page.keyboard.press("Enter")
  await expect(tab(page, "one.tex")).toBeVisible()
  const other = await context.newPage()
  await other.goto(page.url())
  await waitForEditor(other)

  await addFile(page, "two.tex")
  // From the top folder, whichever file the window has opened again.
  await file(other, "main.tex").click()
  await addFile(other, "text/two.tex")
  await other.keyboard.press("Enter")
  // It was free when they typed it.
  await expect(name(page)).toHaveAccessibleDescription(
    "The project already has text/two.tex."
  )
  await file(other, "text").press("Delete")
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(page.getByRole("tree").getByTitle("text/one.tex")).toHaveCount(0)
  await expect(name(page)).toHaveValue("two.tex")
  await expect(name(page)).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(file(other, "two.tex")).toHaveAttribute("title", "text/two.tex")

  // The other renames the same file, which moves its row.
  await file(page, "main.tex").press("F2")
  await page.keyboard.type("paper")
  await file(other, "main.tex").press("F2")
  await name(other, "Rename or move").fill("zz/main.tex")
  await other.keyboard.press("Enter")
  await expect(
    page.getByRole("tree").getByTitle("zz", { exact: true })
  ).toBeVisible()
  await page.keyboard.type("s")
  await expect(name(page, "Rename or move")).toHaveValue("papers.tex")
  await page.keyboard.press("Enter")
  await expect(file(other, "papers.tex")).toHaveAttribute("title", "papers.tex")
})

test("follows a rename in another window, and keeps text deleted there", async ({
  page,
  context,
}) => {
  await createProject(page, "Remote", "LaTeX")
  await waitForEditor(page)
  await file(page, "references.bib").click()
  await goTo(page, "year")
  await page.keyboard.type(" % mine")
  const other = await context.newPage()
  await other.goto(page.url())
  await file(other, "references.bib").press("F2")
  await other
    .getByRole("textbox", { name: "Rename or move" })
    .fill("sources.bib")
  await other.keyboard.press("Enter")
  await expect(tab(page, "sources.bib")).toBeVisible()

  await file(other, "sources.bib").press("Delete")
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click()
  await expect(file(page, "sources.bib")).toHaveCount(0)
  await expect(page.getByText("sources.bib was deleted")).toBeVisible()
  await expect(lines(page)).toContainText("% mine")
  // It is not shared any more, so nobody can type into the void.
  await editor(page).click()
  await page.keyboard.type("lost")
  await expect(lines(page)).not.toContainText("lost")

  await page.getByRole("button", { name: "Add it again" }).click()
  await expect(file(other, "sources.bib")).toBeVisible()
  await expect(tab(page, "sources.bib")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await goTo(page, "% mine")
  await page.keyboard.type(" again")
  await file(other, "sources.bib").click()
  await expect(lines(other)).toContainText("% mine again")
})

async function addText(page: Page, text: string) {
  await editor(page).click()
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText(`\n${text}`)
}

/** Leaves the site no space, or as much as before. */
async function setSpace(page: Page, bytes: number | undefined) {
  const session = await page.context().newCDPSession(page)
  await session.send("Storage.overrideQuotaForOrigin", {
    origin: new URL(page.url()).origin,
    quotaSize: bytes,
  })
}

test.describe("without space", () => {
  test.use({ allowedErrors: [/./] })

  test("says that nothing is saved, and saves once it can", async ({
    page,
  }) => {
    // Chromium looks up the space before the first write, and then remembers it
    // for a while. So there is little from the start.
    await page.goto("/")
    await expect(page.getByText("No projects yet")).toBeVisible()
    await setSpace(page, 200_000)
    await createProject(page, "Full", "LaTeX")
    await waitForEditor(page)
    await addText(page, "% saved")
    await choose(
      page,
      () => page.getByRole("button", { name: "Add files" }).click(),
      {
        name: "large.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("A line of a long text\n".repeat(15_000)),
      }
    )
    const warning = page.getByText("Your latest changes are not saved")
    await expect(warning).toBeVisible()
    await expect(page.getByText("There is no space left")).toBeVisible()

    // The text can be taken out, and typing goes on.
    const zip = await download(page, () =>
      page.getByRole("button", { name: "Download project" }).click()
    )
    const files = unzip(zip.content)
    expect(Buffer.from(files["main.tex"]!).toString()).toContain("% saved")
    expect(files["large.txt"]).toHaveLength(330_000)
    await tab(page, "main.tex").click()
    await addText(page, "And more")

    // Nobody loses it by accident.
    await page.getByRole("button", { name: "All projects" }).click()
    const ask = page.getByRole("alertdialog", {
      name: "Leave and lose changes?",
    })
    await ask.getByRole("button", { name: "Stay" }).click()
    await expect(ask).toBeHidden()
    await expect(lines(page)).toContainText("And more")
    const asked = new Promise<string>((resolve) =>
      page.once("dialog", (dialog) => {
        resolve(dialog.type())
        void dialog.dismiss()
      })
    )
    await page.close({ runBeforeUnload: true })
    expect(await asked).toBe("beforeunload")

    await setSpace(page, undefined)
    // It also tries again by itself, and may be faster.
    await page
      .getByRole("button", { name: "Try again" })
      .click({ timeout: 1000 })
      .catch(() => {})
    await expect(warning).toBeHidden()
    await page.reload()
    await waitForEditor(page)
    await addText(page, "At the end")
    await expect(lines(page)).toContainText("And more")
    await expect(file(page, "large.txt")).toBeVisible()
  })

  test("says so when a new project cannot be stored", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByText("No projects yet")).toBeVisible()
    await setSpace(page, 1)
    await page.getByRole("button", { name: "New project" }).click()
    await page.getByRole("textbox", { name: "Name" }).fill("X")
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toContainText(
      "There is no space left"
    )
  })
})

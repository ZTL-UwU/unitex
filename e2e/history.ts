import { expect, type Page } from "@playwright/test"
import { fillNewProject, lines, replaceAll, waitForEditor } from "./app/app.ts"
import { fromMenu } from "./menus.ts"

export const nameDraft = (page: Page) => nameVersion(page, "First draft")

export async function nameVersion(page: Page, name: string) {
  await fromMenu(page, "File", "Name this version…")
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("textbox").fill(name)
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect(dialog).toBeHidden()
}

export async function localHistory(page: Page) {
  await fillNewProject(page, "Paper", "Typst")
  await waitForEditor(page)
  await replaceAll(page, "Old wording")
  await nameDraft(page)
  await replaceAll(page, "New wording")
  await page.keyboard.press("ControlOrMeta+Shift+h")
  const button = (name: RegExp | string) =>
    page.getByRole("button", { name, exact: typeof name === "string" })
  await button(/^First draft/).click()
  await expect(button("From: First draft")).toBeVisible()
  await button("Restore project…").click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Restore project", exact: true })
    .click()
  await expect(button("Undo")).toBeVisible()
  await expect(button(/^Before restoring/)).toBeVisible()
  await button("Back to editor").click()
  await expect(lines(page)).toContainText("Old wording")
}

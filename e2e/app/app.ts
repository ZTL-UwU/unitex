import { readFile } from "node:fs/promises"

import type { Download, Locator, Page } from "@playwright/test"
import { unzipSync, zipSync } from "fflate"

import { expect } from "./server.ts"

/** What people do in the app, by the names that they see. */
export async function createProject(
  page: Page,
  name: string,
  language: "LaTeX" | "Typst"
) {
  await page.goto("/")
  await fillNewProject(page, name, language)
}

/** Makes a project from the list that is open. */
export async function fillNewProject(
  page: Page,
  name: string,
  language: "LaTeX" | "Typst"
) {
  await page.getByRole("button", { name: "New project" }).click()
  const dialog = page.getByRole("dialog", { name: "New project" })
  await dialog.getByRole("textbox", { name: "Name" }).fill(name)
  await dialog.getByRole("button", { name: language }).click()
  await dialog.getByRole("button", { name: "Create" }).click()
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible()
}

/** Which LaTeX engines there are: see `apps/web/src/sample/engines.ts`. */
export const useEngines = (page: Page, setup: string) =>
  page.addInitScript(
    (setup) => localStorage.setItem("sample-engines", setup),
    setup
  )

export const editor = (page: Page) => page.locator(".monaco-editor").first()
/** The text that the editor shows, without what is out of view. */
export const lines = (page: Page) => editor(page).locator(".view-lines")
export const tab = (page: Page, name: string | RegExp) =>
  page.getByRole("tab", { name })
export const file = (page: Page, name: string | RegExp) =>
  page.getByRole("tree").getByRole("treeitem", { name })
/** A page of the preview, from 1. */
export const sheet = (page: Page, number: number) =>
  page.getByRole("group", { name: `Page ${number}`, exact: true })
export const drawing = (page: Page, number = 1) =>
  sheet(page, number).locator("canvas, img").first()
/** How many errors or warnings there are, such as "1 error". */
export const problemCount = (page: Page, name?: string | RegExp) =>
  page
    .getByRole("region", { name: "Problems" })
    .getByRole("group", { name: "Problems" })
    .getByRole("button", { name, exact: true })

/** Waits until a build is over that found nothing wrong. */
export const isBuilt = (page: Page, { timeout }: { timeout?: number } = {}) =>
  expect
    .poll(
      async () => ({
        ready: await page.getByRole("button", { name: "Build now" }).count(),
        first: await page.getByText("Preparing the first preview").count(),
        problems: await problemCount(page).count(),
      }),
      { timeout, message: "a build without problems" }
    )
    .toEqual({ ready: 1, first: 0, problems: 0 })

export async function waitForEditor(page: Page) {
  await expect(lines(page)).toBeVisible({ timeout: 20_000 })
}

/** Puts the caret at the end of the first line with this text. */
export async function goTo(page: Page, text: string) {
  // Monaco makes only the lines in view, and its search finds all.
  await editor(page).click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.press("Control+F")
  await editor(page).getByRole("textbox", { name: "Find" }).fill(text)
  await page.keyboard.press("Enter")
  await page.keyboard.press("Escape")
  // Monaco notices in a timer that the search lost the focus. Until then, Enter
  // would go to the next match. The page's own timers run after that one, however
  // slow the computer is.
  await expect(
    editor(page).locator(".native-edit-context, textarea").first()
  ).toBeFocused()
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)))
  await page.keyboard.press("End")
}

/** Replaces everything in the open file. */
export async function replaceAll(page: Page, text: string) {
  await editor(page).click()
  await page.keyboard.press("Control+A")
  await page.keyboard.insertText(text)
}

/** Chooses files, or a folder, when the click asks for them. */
export async function choose(
  page: Page,
  click: () => Promise<void>,
  files:
    | string
    | { name: string; mimeType: string; buffer: Buffer }
    | {
        name: string
        mimeType: string
        buffer: Buffer
      }[]
) {
  const asked = page.waitForEvent("filechooser")
  await click()
  await (await asked).setFiles(files)
}

/**
 * Drops files and folders of this computer on something. Returns what the page
 * would do with them: "copy", "none", or null if it leaves them to the browser.
 */
export async function dragFromComputer(
  page: Page,
  to: Locator,
  files: string[]
) {
  const box = (await to.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.evaluate(() => {
    const page = window as { dropWould?: string | null }
    page.dropWould = null
    addEventListener(
      "dragover",
      ({ defaultPrevented, dataTransfer }) => {
        page.dropWould = defaultPrevented ? dataTransfer!.dropEffect : null
      },
      { once: true }
    )
  })
  const devtools = await page.context().newCDPSession(page)
  // 1 lets the page copy, and nothing else.
  const data = { items: [], files, dragOperationsMask: 1 }
  for (const type of ["dragEnter", "dragOver", "drop"] as const) {
    await devtools.send("Input.dispatchDragEvent", { type, ...point, data })
  }
  await devtools.detach()
  return page.evaluate(
    () => (window as { dropWould?: string | null }).dropWould
  )
}

export async function download(
  page: Page,
  click: () => Promise<void>
): Promise<{ name: string; content: Buffer }> {
  const started = page.waitForEvent("download")
  await click()
  const file: Download = await started
  return {
    name: file.suggestedFilename(),
    content: await readFile(await file.path()),
  }
}

export async function menuItem(page: Page, button: Locator, item: string) {
  await button.click()
  await page.getByRole("menuitem", { name: item }).click()
}

export const zipOf = (files: Record<string, string | Uint8Array>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([path, content]) => [
          path,
          typeof content === "string"
            ? new TextEncoder().encode(content)
            : content,
        ])
      )
    )
  )
export const unzip = (zip: Uint8Array) => unzipSync(zip)

/** A small red square. */
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4ISeHFTEMLQkAkL9BAbKfPiIAAAAASUVORK5CYII=",
  "base64"
)

/**
 * Points at a word until the box that explains it says all of this. What a build
 * changes on the page closes the box, and then people point there again.
 */
export async function expectHover(word: Locator, ...texts: string[]) {
  const page = word.page()
  const box = page.locator(".monaco-hover:visible")
  await expect(async () => {
    await page.mouse.move(0, 0)
    await word.hover()
    for (const text of texts) {
      await expect(box).toContainText(text, { timeout: 4000 })
    }
  }).toPass({ timeout: 30_000 })
}

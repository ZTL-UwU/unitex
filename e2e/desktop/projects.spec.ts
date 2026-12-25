import { writeFile } from "node:fs/promises"

import type { Page } from "@playwright/test"

import {
  choose,
  drawing,
  editor,
  file,
  fillNewProject,
  goTo,
  isBuilt,
  lines,
  waitForEditor,
} from "../app/app.ts"
import { expect, test } from "./desktop.ts"

const picture = (page: Page) =>
  drawing(page)
    .screenshot()
    .then(
      (image) => image.toString("base64"),
      // The viewer was just putting a new drawing in its place.
      () => ""
    )

async function openProject(page: Page, name: string) {
  await page.getByRole("link", { name }).click()
  await waitForEditor(page)
}

test("writes a Typst project without a network, and keeps every word", async ({
  start,
}) => {
  test.setTimeout(120_000)
  let { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  await fillNewProject(page, "Short paper", "Typst")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  await isBuilt(page)
  await expect.poll(() => picture(page)).not.toBe("")
  const before = await picture(page)
  await goTo(page, "= Introduction")
  await page.keyboard.type(" to flying")
  await expect
    .poll(async () => ["", before].includes(await picture(page)))
    .toBe(false)

  // The title bar over the page must let clicks through.
  await page.getByRole("button", { name: "All projects" }).click()
  await openProject(page, "Short paper")

  // However the app ends, right after the last key.
  const ends = {
    "the window closes": () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.close()
      ),
    "the app quits": () => app.evaluate(({ app }) => app.quit()),
    "the system stops it": () => Promise.resolve(app.process().kill()),
  }
  for (const [name, end] of Object.entries(ends)) {
    await goTo(page, "to flying")
    await page.keyboard.insertText(`, until ${name}`)
    const ended = app.waitForEvent("close")
    await Promise.all([end().catch(() => {}), ended])
    ;({ app, page } = await start())
    await openProject(page, "Short paper")
    await expect(lines(page)).toContainText(`until ${name}`)
  }
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
})

test("keeps large files and edits when the window closes at once", async ({
  start,
}, info) => {
  test.setTimeout(120_000)
  let { app, page } = await start()
  await fillNewProject(page, "Long paper", "Typst")
  await waitForEditor(page)
  const add = async (name: string, content: Buffer) => {
    const path = info.outputPath(name)
    await writeFile(path, content)
    const button = page.getByRole("button", { name: "Add files" })
    await choose(page, () => button.click(), path)
  }
  const restart = async () => {
    const ended = app.waitForEvent("close")
    const closing = app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.close()
    )
    await Promise.all([closing.catch(() => {}), ended])
    ;({ app, page } = await start())
    await openProject(page, "Long paper")
  }

  // An edit of more than one message.
  await add("data.csv", Buffer.from("1.234 5.678\n".repeat(120_000)))
  await expect(file(page, "data.csv")).toBeVisible()
  await restart()
  await expect(file(page, "data.csv")).toBeVisible()

  // A sentence typed while a file is stored.
  await add("film.bin", Buffer.alloc(40 * 1024 * 1024, 0xff))
  await file(page, "main.typ").click()
  await editor(page).click()
  await page.keyboard.insertText("Typed in the meantime. ")
  await expect(lines(page)).toContainText("Typed in the meantime.")
  await restart()
  await expect(lines(page)).toContainText("Typed in the meantime.")
})

test("asks before the window closes on text that is not saved", async ({
  start,
}) => {
  const { app, page } = await start()
  // As the page does when storing fails: see `e2e/app/saving.spec.ts`.
  await page.evaluate(() =>
    addEventListener("beforeunload", (event) => event.preventDefault())
  )
  // Chromium asks only about pages that someone used.
  await page.getByRole("button", { name: "New project" }).click()
  const close = (answer: "Stay" | "Close") =>
    app.evaluate(async ({ BrowserWindow, dialog }, answer) => {
      const window = BrowserWindow.getAllWindows()[0]!
      const asked = new Promise<void>((done) => {
        dialog.showMessageBoxSync = (...options: unknown[]) => {
          const { buttons } = options.at(-1) as { buttons: string[] }
          done()
          return buttons.indexOf(answer)
        }
      })
      window.close()
      await asked
    }, answer)
  await close("Stay")
  await expect(page.getByRole("dialog")).toBeVisible()
  const closed = page.waitForEvent("close")
  await Promise.all([closed, close("Close").catch(() => {})])
})

test("offers to reload or quit when the page's process ends", async ({
  start,
}) => {
  const { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  const crash = (answer: "Reload" | "Quit") =>
    app.evaluate(async ({ BrowserWindow, dialog }, answer) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]!
      const asked = new Promise<void>((done) => {
        dialog.showMessageBox = (async (...options: unknown[]) => {
          const { buttons } = options.at(-1) as { buttons: string[] }
          done()
          return { response: buttons.indexOf(answer), checkboxChecked: false }
        }) as typeof dialog.showMessageBox
      })
      process.kill(webContents.getOSProcessId(), "SIGKILL")
      await asked
    }, answer)

  await crash("Reload")
  // Playwright gives up on a page that crashed. The main process does not.
  const text = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(
        "document.body.innerText"
      )
    )
  await expect.poll(text).toContain("No projects yet")

  const closed = app.waitForEvent("close")
  await Promise.all([closed, crash("Quit").catch(() => {})])
})

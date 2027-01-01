import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Page } from "@playwright/test"

import {
  drawing,
  fillNewProject,
  goTo,
  lines,
  sheet,
  waitForEditor,
} from "../app/app.ts"
import { expect, test } from "./desktop.ts"

const suggestions = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row")

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Types a word, and waits for this in the list. Not all of it at once, because
 * the list gets what a server adds at the first key after its answer. A server
 * that has just started can answer after the last key, which is then typed again.
 */
async function completes(page: Page, typed: string, label: string) {
  await page.keyboard.type(typed, { delay: 60 })
  const suggestion = suggestions(page).filter({ hasText: label }).first()
  await expect(async () => {
    if (!(await suggestion.isVisible())) {
      await page.keyboard.press("Backspace")
      await page.keyboard.type(typed.at(-1)!)
    }
    await expect(suggestion).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 15_000 })
}

/** A folder with a TexLab that takes this long for an answer. */
function standIn(answerMs = 20): string {
  const programs = realpathSync(mkdtempSync(join(tmpdir(), "unitex-programs-")))
  const script = resolve(
    import.meta.dirname,
    "../../apps/desktop/test/texlab-stand-in.mjs"
  )
  const code = readFileSync(script, "utf8").replace(
    "}), 20)",
    `}), ${answerMs})`
  )
  const program = `#!${process.execPath}\n${code}`
  writeFileSync(join(programs, "texlab"), program, { mode: 0o755 })
  return programs
}

test("a slow TexLab does not hold up our own list", async ({ start }) => {
  test.skip(process.platform === "win32", "It starts no script as a program")
  const programs = standIn(400)
  const { page } = await start({ programs })
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  await goTo(page, "\\begin{document}")
  await page.keyboard.press("Enter")
  for (const delay of [80, 160]) {
    // With no pause that a list could wait for.
    await page.keyboard.type("\\textbf", { delay })
    await page.keyboard.press("Tab")
    await page.keyboard.type("bold")
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
  }
  const line = lines(page).locator(".view-line").filter({ hasText: "bold" })
  await expect(line).toHaveText(["\\textbf{bold}", "\\textbf{bold}"])
  rmSync(programs, { recursive: true })
})

test("writing goes on when TexLab is killed", async ({ data, start }) => {
  test.skip(process.platform === "win32", "It starts no script as a program")
  const programs = standIn()
  const { app, page } = await start({ programs })
  const pids = () =>
    Array.from(
      readFileSync(join(data, "texlab/run/notes"), "utf8").matchAll(
        /^\{"pid":(\d+)/gm
      ),
      ([, pid]) => Number(pid)
    )
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  expect(await page.evaluate(() => unitexDesktop.findTexlab!())).toBe(
    "installed"
  )
  await goTo(page, "\\begin{document}")
  await page.keyboard.press("Enter")
  await completes(page, "First \\fromtex", "\\fromtexlab")
  await page.keyboard.press("Tab")
  expect(pids()).toHaveLength(1)

  // In the middle of a word.
  await page.keyboard.type(", sec")
  process.kill(pids()[0]!, "SIGKILL")
  await page.keyboard.type("ond, ")
  await completes(page, "\\textbf", "\\textbf")
  await page.keyboard.press("Tab")
  await page.keyboard.type("third")
  const line = lines(page).locator(".view-line").filter({ hasText: "First" })
  const written = "First \\fromtexlab, second, \\textbf{third}"
  await expect(line).toHaveText(written)

  // It starts again after a pause.
  await expect.poll(() => pids().length).toBe(2)
  await page.keyboard.press("End")
  await completes(page, " \\fromtex", "\\fromtexlab")
  await page.keyboard.press("Tab")

  // It ends with the project, and all that was written is stored.
  await page.getByRole("button", { name: "All projects" }).click()
  await expect.poll(() => pids().filter(isRunning)).toEqual([])
  await page.getByRole("link", { name: "Paper" }).click()
  await waitForEditor(page)
  await expect(line).toHaveText(`${written} \\fromtexlab`)

  // And with the app, also if that is killed.
  await goTo(page, "First")
  await completes(page, " \\fromtex", "\\fromtexlab")
  expect(pids().filter(isRunning)).toHaveLength(1)
  app.process().kill("SIGKILL")
  await expect.poll(() => pids().filter(isRunning)).toEqual([])
  rmSync(programs, { recursive: true })
})

test("writing goes on when Tinymist's worker ends", async ({ start }) => {
  const { page } = await start()
  await fillNewProject(page, "Short paper", "Typst")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible({ timeout: 30_000 })
  await goTo(page, "= Introduction")
  await page.keyboard.press("Enter")
  await completes(page, "#uppe", "upper")
  await page.keyboard.press("Escape")

  const workers = () =>
    page.workers().filter((worker) => worker.url().includes("tinymist"))
  expect(workers()).toHaveLength(1)
  const [worker] = workers()
  const gone = worker!.waitForEvent("close")
  // As a crash does: the page only hears that nothing comes any more.
  await worker!.evaluate(() => void setTimeout(() => self.close()))
  await gone

  await page.keyboard.type("r[lemon], two #pagebreak()")
  const line = lines(page).locator(".view-line").filter({ hasText: "lemon" })
  const written = "#upper[lemon], two #pagebreak()"
  await expect(line).toHaveText(written)
  await expect(sheet(page, 2)).toBeAttached()

  // All of it is stored, and the project gets a new Tinymist.
  await page.getByRole("button", { name: "All projects" }).click()
  await page.getByRole("link", { name: "Short paper" }).click()
  await waitForEditor(page)
  await expect(line).toHaveText(written)
  await expect.poll(() => workers().length, { timeout: 30_000 }).toBe(1)
  await goTo(page, "lemon")
  await page.keyboard.press("Enter")
  await completes(page, "#lowe", "lower")
})

test("formats LaTeX with what the app brings along", async ({ start }) => {
  const { page } = await start()
  await fillNewProject(page, "Short paper", "LaTeX")
  await waitForEditor(page)
  await goTo(page, "\\begin{document}")
  await page.keyboard.press("Enter")
  await page.keyboard.insertText("      Far from the margin.")
  const line = lines(page).locator(".view-line").filter({ hasText: "Far from" })
  await expect.poll(() => line.textContent()).toMatch(/^\s+Far/)
  await page.keyboard.press("Shift+Alt+f")
  await expect.poll(() => line.textContent()).toMatch(/^Far/)
})

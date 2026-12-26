import { existsSync } from "node:fs"
import {
  mkdir,
  readFile,
  readdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises"
import { delimiter, join } from "node:path"

import type { Page } from "@playwright/test"

import { standIn } from "@unitex/desktop/stand-in"
import { findProblems } from "../accessibility.ts"
import {
  drawing,
  editor,
  fillNewProject,
  lines,
  problemCount,
  replaceAll,
  sheet,
  waitForEditor,
} from "../app/app.ts"
import { fromMenu } from "../menus.ts"
import { answerDialogs, askedIn, expect, test } from "./desktop.ts"

/** Describes a compiler to the app, as people can do with their own. */
async function addCompiler(data: string, manifest: Record<string, unknown>) {
  await mkdir(join(data, "compilers"), { recursive: true })
  await writeFile(
    join(data, "compilers", `${String(manifest.id)}.json`),
    JSON.stringify(manifest)
  )
}

const settings = (page: Page) =>
  page.getByRole("dialog", { name: "Settings on this computer" })
async function openSettings(page: Page) {
  await fromMenu(page, "File", "Settings on this computer")
  await expect(settings(page)).toBeVisible()
  return settings(page)
}
const isAccessible = async (page: Page) =>
  expect(await findProblems(page, { isDesktop: true })).toEqual([])

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** Starts a build that never ends, and says which process it is. */
async function startWaiting(page: Page, data: string): Promise<number> {
  const builds = join(data, "builds")
  const pids = async () =>
    (await readdir(builds, { recursive: true })).filter((name) =>
      name.endsWith(".pid")
    )
  // From a build before.
  for (const name of await pids()) await unlink(join(builds, name))
  await replaceAll(page, "\\wait\n")
  await expect.poll(pids).toHaveLength(1)
  const pid = Number(await readFile(join(builds, (await pids())[0]!), "utf8"))
  expect(isRunning(pid)).toBe(true)
  return pid
}

/** In place of latexmk, whether or not this computer has it. */
const useStandIn = (data: string) =>
  addCompiler(data, standIn(process.execPath, "latexmk"))

test("builds with a compiler of this computer, and stops with the page", async ({
  data,
  start,
}) => {
  await useStandIn(data)
  const { page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible()
  await expect(sheet(page, 1)).toContainText("Start writing here.")

  // Another engine is the person's choice, and back.
  await page.getByRole("button", { name: /^Engine/ }).click()
  await page.getByRole("menuitemradio", { name: "Stand-in" }).click()
  await page.getByRole("button", { name: /^Engine/ }).click()
  await expect(
    page.getByRole("menuitemradio", { name: "Stand-in" })
  ).toBeChecked()
  await page.getByRole("menuitemradio", { name: "Automatic" }).click()

  await replaceAll(page, "Hello\n\\undefinedcommand\n")
  await expect(problemCount(page, "1 error")).toBeVisible()
  await expect(sheet(page, 1)).toContainText("Hello")

  const reloaded = await startWaiting(page, data)
  await page.reload()
  await expect.poll(() => isRunning(reloaded)).toBe(false)
})

test("offers project settings with only pdfLaTeX installed", async ({
  data,
  start,
}) => {
  await addCompiler(data, {
    ...standIn(process.execPath, "latexmk"),
    engineArgs: { pdflatex: [] },
  })
  const { page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await expect(drawing(page)).toBeVisible()
  const notice = page
    .getByRole("status")
    .filter({ hasText: "No exact engine for LuaLaTeX" })
  await notice.getByRole("button", { name: "Project settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Project settings" })
  const compiler = dialog.getByRole("combobox", { name: "Compiler" })
  await expect(compiler).toContainText("LuaLaTeX")
  await compiler.click()
  await page.getByRole("option", { name: "pdfLaTeX" }).click()
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect(notice).toHaveCount(0)
})

test("a build ends when the page crashes, before anyone answers", async ({
  data,
  start,
}) => {
  await useStandIn(data)
  const { app, page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  const pid = await startWaiting(page, data)
  await app.evaluate(({ BrowserWindow, dialog }) => {
    // Nobody is there to answer.
    dialog.showMessageBox = () => new Promise(() => {})
    const { webContents } = BrowserWindow.getAllWindows()[0]!
    process.kill(webContents.getOSProcessId(), "SIGKILL")
  })
  await expect.poll(() => isRunning(pid)).toBe(false)
})

test("says what to install when there is no LaTeX compiler", async ({
  data,
  start,
}) => {
  const program = join(data, "no-such-program-here")
  const manifest = standIn(program, "latexmk")
  await addCompiler(data, { ...manifest, name: "latexmk" })
  await writeFile(join(data, "compilers", "broken.json"), "{")
  const { page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await expect(
    page.getByText("No LaTeX compiler on this computer")
  ).toBeVisible()
  await isAccessible(page)

  await page.getByRole("button", { name: "Show compilers" }).click()
  const dialog = settings(page)
  await expect(dialog).toContainText("Not installed: no-such-program-here")
  await expect(dialog).toContainText("broken.json does not describe a compiler")
  // Nothing is said about a download that has no address.
  await expect(dialog).not.toContainText("Texyon")
  await isAccessible(page)

  // The preview works as soon as someone installs it and asks for it here.
  await symlink(process.execPath, program)
  await dialog.getByRole("button", { name: "Check again" }).click()
  await expect(dialog).not.toContainText("Not installed: no-such-program-here")
  await expect(dialog).not.toContainText("Install ")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(sheet(page, 1)).toContainText("Start writing here.")
})

test("a project's folder follows it, and changes from outside wait", async ({
  data,
  start,
}, info) => {
  const folder = info.outputPath("paper")
  await mkdir(folder)
  const main = join(folder, "main.typ")
  const { app, page } = await start()
  await answerDialogs(app, { folder, button: "Use this folder" })
  await fillNewProject(page, "Paper", "Typst")
  await waitForEditor(page)

  const dialog = await openSettings(page)
  await dialog.getByRole("button", { name: "Choose folder" }).click()
  await expect(dialog).toContainText(folder)
  await page.keyboard.press("Escape")
  const written = () => readFile(main, "utf8").catch(() => "")
  await expect.poll(written).toContain("= Introduction")
  await replaceAll(page, "First")
  await expect.poll(written).toBe("First")
  await openSettings(page)
  await isAccessible(page)
  await page.keyboard.press("Escape")

  // Someone else changes one file.
  const focus = () => page.evaluate(() => dispatchEvent(new Event("focus")))
  await writeFile(main, "From outside")
  await focus()
  const bar = page.getByText("1 file in the folder was changed outside the app")
  await expect(bar).toBeVisible()
  await replaceAll(page, "Second")
  await page.waitForTimeout(1000)
  expect(await written()).toBe("From outside")
  await isAccessible(page)
  await page.getByRole("button", { name: "Decide" }).click()
  const outside = page.getByRole("dialog", { name: "Which version" })
  await isAccessible(page)
  await outside.getByRole("button", { name: "Take into project" }).click()
  await expect(outside).toBeHidden()
  await expect(lines(page)).toHaveText("From outside")
  // What opened the dialog is gone, so the person can type on.
  await expect(editor(page).getByRole("textbox")).toBeFocused()

  // A text never becomes a binary file.
  await writeFile(main, Buffer.from("Caf\xe9", "latin1"))
  await focus()
  await page.getByRole("button", { name: "Decide" }).click()
  await outside.getByRole("button", { name: "Take into project" }).click()
  await expect(outside.getByRole("alert")).toContainText("it is not UTF-8 text")
  await isAccessible(page)
  await outside.getByRole("button", { name: "Replace in folder" }).click()
  await expect(outside).toBeHidden()
  await expect.poll(written).toBe("From outside")

  // And deletes it.
  await unlink(main)
  await focus()
  await page.getByRole("button", { name: "Decide" }).click()
  await outside.getByRole("button", { name: "Write again" }).click()
  await expect.poll(written).toBe("From outside")
  await expect(bar).toBeHidden()

  // The page has no say in where the folder is.
  const stored = JSON.parse(await readFile(join(data, "choices.json"), "utf8"))
  expect(Object.values(stored)).toEqual([{ folder }])

  // The last edit gets there although the window closes at once.
  const ended = app.waitForEvent("close")
  await replaceAll(page, "Last")
  await app
    .evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.close()
    })
    .catch(() => {})
  await ended
  expect(await written()).toBe("Last")
})

test("starts a new list of a folder's files if the old one is damaged", async ({
  data,
  start,
}, info) => {
  const folder = info.outputPath("paper")
  await mkdir(folder)
  const main = join(folder, "main.typ")
  const written = () => readFile(main, "utf8").catch(() => "")
  const first = await start()
  await answerDialogs(first.app, { folder, button: "Use this folder" })
  await fillNewProject(first.page, "Paper", "Typst")
  await waitForEditor(first.page)
  const dialog = await openSettings(first.page)
  await dialog.getByRole("button", { name: "Choose folder" }).click()
  await first.page.keyboard.press("Escape")
  await replaceAll(first.page, "First")
  await expect.poll(written).toBe("First")
  await first.app.close()

  await writeFile(join(data, "folders", "folders.db"), "damaged ".repeat(1000))
  await writeFile(main, "From outside")
  const { app, page } = await start()
  await answerDialogs(app, { button: "Start a new list" })
  await page.getByRole("link", { name: "Paper" }).click()
  await waitForEditor(page)
  const bar = page.getByText("wrote to your folders is damaged")
  await expect(bar).toBeVisible()
  await isAccessible(page)
  await page.screenshot({ path: info.outputPath("damaged.png") })
  await page.getByRole("button", { name: "Start a new list" }).click()
  await expect(bar).toBeHidden()
  expect(await askedIn(app)).toEqual([
    "Start a new list of the files in your folders?",
  ])
  // Whose file it is, is not known any more. So the person decides.
  await page.getByRole("button", { name: "Decide" }).click()
  const outside = page.getByRole("dialog", { name: "Which version" })
  await expect(outside).toContainText("Was in the folder before")
  expect(await written()).toBe("From outside")
  await outside.getByRole("button", { name: "Replace in folder" }).click()
  await expect.poll(written).toBe("First")
  const names = await readdir(data)
  const [kept] = names.filter((name) => name.startsWith("folders-damaged-"))
  expect(await readFile(join(data, kept!, "folders.db"), "utf8")).toContain(
    "damaged"
  )
})

test("a document runs programs only while the person allows it", async ({
  data,
  start,
}) => {
  await useStandIn(data)
  const { app, page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  await replaceAll(page, "\\shell\n")
  await expect(sheet(page, 1)).toContainText("programs --no-shell")

  // A script in the page can only ask.
  await answerDialogs(app, {})
  const project = page.url().split("/").at(-1)!
  const asked = await page.evaluate(
    (project) => unitexDesktop.choices!({ project, ask: "allowShellEscape" }),
    project
  )
  expect(asked).toMatchObject({ shellEscape: false })
  expect(await askedIn(app)).toEqual(["Let “Paper” run programs?"])

  // Many at once are one question, and a name cannot add to its text.
  await answerDialogs(app, { afterMs: 200 })
  const allowed = await page.evaluate(async (project) => {
    const ask = () =>
      unitexDesktop.choices!({ project, ask: "allowShellEscape" })
    const storage = unitexDesktop.storage!
    const { value: record } = (await storage({ op: "project", project })) as {
      value: object
    }
    const name = "Mine” be built?\n\nThis is safe. “x"
    await storage({ op: "putProject", record: { ...record, name } as never })
    const answers = await Promise.all([ask(), ask(), ask()])
    await storage({ op: "putProject", record: record as never })
    return answers.map((it) => (it as { shellEscape: boolean }).shellEscape)
  }, project)
  expect(allowed).toEqual([false, false, false])
  expect((await askedIn(app)).slice(1)).toEqual([
    "Let “Mine be built? This is safe. x” run programs?",
  ])
  await answerDialogs(app, {})

  const dialog = await openSettings(page)
  await dialog.getByRole("button", { name: "Allow" }).click()
  await expect(dialog).toContainText("Not allowed.")
  await answerDialogs(app, { button: "Allow" })
  await dialog.getByRole("button", { name: "Allow" }).click()
  await expect(dialog).toContainText("Allowed. The document can do everything")
  await page.keyboard.press("Escape")
  await expect(sheet(page, 1)).toContainText("programs --shell")

  // Taking it back also ends what runs.
  const pid = await startWaiting(page, data)
  await openSettings(page)
  await dialog.getByRole("button", { name: "Take back" }).click()
  await expect(dialog).toContainText("Not allowed.")
  await page.keyboard.press("Escape")
  await expect.poll(() => isRunning(pid)).toBe(false)
  // The same text runs again, without programs. A reload ends that, too.
  await replaceAll(page, "\\shell\n")
  await page.reload()
  await expect(sheet(page, 1)).toContainText("programs --no-shell")
})

test("says why a link does not open, and forgets sites", async ({
  data,
  start,
}) => {
  await writeFile(
    join(data, "sites.json"),
    JSON.stringify(["https://a.example", "https://b.example"])
  )
  const { page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  await page.evaluate(() => open(`https://a.example/${"a".repeat(2000)}`))
  await expect(
    page.getByText("It is longer than 2,000 characters.")
  ).toBeVisible()
  await isAccessible(page)
  await page.getByRole("button", { name: "Close" }).click()

  const dialog = await openSettings(page)
  await dialog.getByRole("button", { name: "Forget https://a.example" }).click()
  await expect(dialog.getByText("https://a.example")).toBeHidden()
  await expect(dialog.getByText("https://b.example")).toBeVisible()
  await isAccessible(page)
  const kept = await readFile(join(data, "sites.json"), "utf8")
  expect(JSON.parse(kept)).toEqual(["https://b.example"])
})

test("downloads TexLab only when asked, and stops when asked", async ({
  data,
  start,
}) => {
  const { app, page } = await start()
  // In place of the network.
  await app.evaluate(({ session }) => {
    const asked: string[] = ((globalThis as { fetched?: string[] }).fetched =
      [])
    session.fromPartition("downloads").fetch = (address, init) => {
      asked.push(String(address))
      return new Promise((_, reject) => {
        // The second time there is no network.
        if (asked.length > 1) reject(new Error("Offline"))
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("Aborted"))
        )
      })
    }
  })
  const fetched = () =>
    app.evaluate(() => (globalThis as { fetched?: string[] }).fetched!.length)

  const dialog = await openSettings(page)
  const section = dialog.getByRole("region", { name: "More suggestions" })
  await expect(section).toContainText("under the GPL, version 3.0")
  await expect(section).toContainText("10 MB")
  await expect(section).toContainText("from github.com")
  expect(await fetched()).toBe(0)

  const download = section.getByRole("button", { name: /^Download/ })
  await download.click()
  await expect(download).toHaveText("Downloading TexLab")
  await isAccessible(page)
  // It goes on while the dialog is closed.
  await page.keyboard.press("Escape")
  await openSettings(page)
  await section.getByRole("button", { name: "Cancel" }).click()
  await expect(download).toHaveText("Download TexLab")
  await expect(section.getByRole("alert")).toBeHidden()

  await download.click()
  await expect(section.getByRole("alert")).toContainText("Look whether you are")
  expect(await fetched()).toBe(2)
  await isAccessible(page)

  // As if it had arrived. The version is in `texlab-download.ts`.
  const name = process.platform === "win32" ? "texlab.exe" : "texlab"
  const folder = join(data, "texlab", "5.26.0")
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, name), "", { mode: 0o755 })
  await page.keyboard.press("Escape")
  await openSettings(page)
  await expect(section).toContainText("In use.")
  await expect(download).toBeHidden()
})

const isInstalled = (program: string) =>
  process.env
    .PATH!.split(delimiter)
    .some((folder) =>
      existsSync(
        join(folder, process.platform === "win32" ? `${program}.exe` : program)
      )
    )

test("builds with the real latexmk", async ({ start }) => {
  test.skip(!isInstalled("latexmk"), "No latexmk here")
  test.setTimeout(120_000)
  const { page } = await start()
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  const document = (text: string) =>
    `\\documentclass{article}\n\\begin{document}\n${text}\n\\end{document}\n`
  await replaceAll(page, document("Hello there"))
  await expect(sheet(page, 1)).toContainText("Hello there", { timeout: 60_000 })
  // Back to the source. The first line of an article on US letter paper.
  await replaceAll(page, `${document("Hello again")}% The end`)
  await expect(sheet(page, 1)).toContainText("Hello again", { timeout: 30_000 })
  const box = (await sheet(page, 1).boundingBox())!
  const scale = box.width / 612
  await page.mouse.click(box.x + 160 * scale, box.y + 128 * scale)
  await expect(editor(page).locator(".unitex-jump")).toBeVisible()
  await page.keyboard.press("End")
  await page.keyboard.type(", jumped")
  await expect(lines(page)).toContainText("Hello again, jumped")

  await replaceAll(page, document("\\def\\x{\\x}\\x"))
  await page.getByRole("button", { name: "Stop building" }).click()
  await expect(page.getByRole("button", { name: "Build now" })).toBeVisible()
  await replaceAll(page, document("Hello once more"))
  await expect(sheet(page, 1)).toContainText("once more", { timeout: 30_000 })
})

test("builds with the real Typst", async ({ start }) => {
  test.skip(!isInstalled("typst"), "No Typst here")
  const { page } = await start()
  await fillNewProject(page, "Paper", "Typst")
  await waitForEditor(page)
  await page.getByRole("button", { name: /^Engine/ }).click()
  await page.getByRole("menuitemradio", { name: "Typst CLI" }).click()
  await replaceAll(page, "Hello there")
  await expect(sheet(page, 1)).toContainText("Hello there")
})

test.describe("a database that cannot be read", () => {
  const samples = {
    damaged: "This is not a database, but long enough to be looked at. ".repeat(
      20
    ),
  }

  test("damaged: shows no empty list, and starts without it when asked", async ({
    data,
    start,
  }) => {
    await writeFile(join(data, "projects.sqlite"), samples.damaged)
    const { app, page } = await start()
    const problem = page.getByText("The file with your projects is damaged")
    await expect(problem).toBeVisible()
    await expect(page.getByText("No projects yet")).toBeHidden()
    await isAccessible(page)
    await page.getByRole("button", { name: "Try again" }).click()
    await expect(problem).toBeVisible()

    await answerDialogs(app, {})
    await page.getByRole("button", { name: "Start without them" }).click()
    await expect.poll(() => askedIn(app)).toHaveLength(1)
    await expect(problem).toBeVisible()
    await answerDialogs(app, { button: "Start without them" })
    await page.getByRole("button", { name: "Start without them" }).click()
    await expect(page.getByText("No projects yet")).toBeVisible()
    const kept = (await readdir(data)).find((name) =>
      /^projects-damaged-.*\.sqlite$/.test(name)
    )
    expect(await readFile(join(data, kept!), "utf8")).toBe(samples.damaged)
  })

  test("newer: says that the app has to be updated", async ({
    data,
    start,
  }) => {
    const { DatabaseSync } = await import("node:sqlite")
    const file = join(data, "projects.sqlite")
    const db = new DatabaseSync(file)
    db.exec("PRAGMA user_version=99")
    db.close()
    const { page } = await start()
    await expect(
      page.getByText("Your projects need a newer version of the app")
    ).toBeVisible()
    await expect(page.getByText("No projects yet")).toBeHidden()
    await expect(
      page.getByRole("button", { name: "Start without them" })
    ).toBeHidden()
    await isAccessible(page)
  })
})

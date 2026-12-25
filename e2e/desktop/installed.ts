/**
 * Only the installers workflow runs this against the installed executable. The
 * second argument is the folder where the app should keep its data by itself.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { chromium, expect, type CDPSession, type Page } from "@playwright/test"
import {
  drawing,
  fillNewProject,
  isBuilt,
  lines,
  waitForEditor,
} from "../app/app.ts"

const [executable, data, texlab] = process.argv.slice(2)
assert(executable && data)
const portFile = join(data, "DevToolsActivePort")

/** What the page's scripts see is one thing, the limits of its process another. */
async function processSandbox(browser: CDPSession) {
  const { commandLine } = await browser.send("SystemInfo.getInfo")
  // The app turns it on for every page, which also drops `--no-sandbox`. On
  // Linux that comes too late, because pages start from an earlier process.
  assert.match(commandLine, /--enable-sandbox/)
  assert.doesNotMatch(commandLine, /--no-sandbox/)
  if (process.platform !== "linux") return
  const { processInfo } = await browser.send("SystemInfo.getProcessInfo")
  const renderers = processInfo.filter(({ type }) => type === "renderer")
  assert(renderers.length > 0)
  for (const { id } of renderers) {
    const status = await readFile(`/proc/${id}/status`, "utf8")
    // It filters system calls and has a process number of its own namespace.
    assert.match(status, /^Seccomp:\s*2$/m)
    assert.match(status, /^NSpid:\s*\d+\s+\d+/m)
  }
}

async function sandbox(page: Page) {
  // Inside a sandboxed preload, Electron supplies process as a local variable.
  const session = await page.context().newCDPSession(page)
  await session.send("Debugger.enable")
  await session.send("Debugger.setBreakpointByUrl", {
    urlRegex: "preload[.]cjs$",
    lineNumber: 0,
  })
  const probe = new Promise<unknown>((resolve, reject) => {
    session.once("Debugger.paused", ({ callFrames }) => {
      void session
        .send("Debugger.evaluateOnCallFrame", {
          callFrameId: callFrames[0]!.callFrameId,
          expression: "process.sandboxed",
        })
        .then(async ({ result }) => {
          await session.send("Debugger.resume")
          resolve(result.value)
        })
        .catch(reject)
    })
  })
  const [enabled] = await Promise.all([probe, page.reload({ timeout: 20000 })])
  assert.equal(enabled, true)
  await session.detach()
  assert(
    await page.evaluate(() => !("process" in window) && !("require" in window))
  )
}

// The browser endpoint comes up before Electron has attached its window.
// Attaching Playwright during that interval can leave it waiting for a target.
async function ready(endpoint: string) {
  const targets = (await (await fetch(endpoint + "/json/list")).json()) as {
    url: string
    webSocketDebuggerUrl: string
  }[]
  const target = targets.find((t) => t.url === "app://unitex/")
  if (!target) return false
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  try {
    await once(socket, "open")
    const message = once(socket, "message")
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: {
          expression:
            'document.readyState === "complete" && document.body.innerText.includes("New project")',
        },
      })
    )
    const [event] = await message
    return JSON.parse(event.data).result?.result.value === true
  } finally {
    socket.close()
  }
}

const flags =
  process.platform === "linux"
    ? ["--ozone-platform=headless", "--ozone-override-screen-size=1366,850"]
    : []

async function session(check: (page: Page) => Promise<void>) {
  await rm(portFile, { force: true })
  const app = spawn(executable!, ["--remote-debugging-port=0", ...flags], {
    stdio: "inherit",
  })
  const exit = once(app, "exit")
  try {
    let endpoint = ""
    await expect
      .poll(
        async () => {
          // Windows can see the port file while Chromium still owns it exclusively.
          const content = await readFile(portFile, "utf8").catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT" || error.code === "EBUSY") return ""
              throw error
            }
          )
          const port = Number.parseInt(content)
          if (!port) return false
          endpoint = `http://127.0.0.1:${port}`
          return ready(endpoint).catch(() => false)
        },
        { timeout: 30000 }
      )
      .toBe(true)
    const browser = await chromium.connectOverCDP(endpoint, {
      noDefaults: true,
      timeout: 15000,
    })
    const page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => p.url().startsWith("app://unitex/"))!
    page.setDefaultTimeout(20000)
    const cdp = await browser.newBrowserCDPSession()
    await processSandbox(cdp)
    await check(page)
    await cdp.send("Browser.close").catch(() => {})
    await expect.poll(() => app.exitCode, { timeout: 20000 }).toBe(0)
    await exit
  } finally {
    if (app.exitCode === null) app.kill()
  }
}

await session(async (page) => {
  await sandbox(page)
  await fillNewProject(page, "Installed paper", "Typst")
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible({ timeout: 60000 })
  await isBuilt(page, { timeout: 30000 })
  // The preview may replace the drawing meanwhile, which leaves no picture.
  const picture = () =>
    drawing(page)
      .screenshot({ timeout: 5000 })
      .then(
        (b) => b.toString("base64"),
        () => ""
      )
  let before = ""
  await expect
    .poll(async () => (before = await picture()), { timeout: 30000 })
    .not.toBe("")
  await lines(page).locator(".view-line").first().click()
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home"
  )
  await page.keyboard.insertText("Orchards\n\n")
  await expect(lines(page)).toContainText("Orchards")
  await expect
    .poll(async () => (await picture()) || before, { timeout: 30000 })
    .not.toBe(before)
  await isBuilt(page, { timeout: 30000 })
})

await session(async (page) => {
  await page.getByRole("link", { name: "Installed paper" }).click()
  await waitForEditor(page)
  await expect(lines(page)).toContainText("Orchards")
  // Starting it again leaves the first window and its data alone.
  const second = spawn(executable, flags, { stdio: "inherit" })
  assert.deepEqual(
    await once(second, "exit", { signal: AbortSignal.timeout(20000) }),
    [0, null]
  )
  await expect(lines(page)).toContainText("Orchards")
  if (texlab === "texlab") {
    assert.equal(
      await page.evaluate(() => unitexDesktop.downloadTexlab!()),
      "done"
    )
    assert.equal(
      await page.evaluate(() => unitexDesktop.findTexlab!()),
      "downloaded"
    )
    const labels = await page.evaluate(async () => {
      const answer = (await unitexDesktop.completeLatex!({
        project: crypto.randomUUID(),
        language: "latex",
        text: "\\usepackage{tikz-}",
        line: 0,
        character: 17,
      })) as { items: { label: string }[] } | null
      return answer?.items.map((item) => item.label)
    })
    assert(labels?.includes("tikz-cd"))
    console.log("TexLab completed tikz-cd")
  }
})

// The packaged app. With S1_OUT set it tests itself without a visible window.
const { app, BrowserWindow, protocol, session } = require("electron")
const { readFile, writeFile } = require("node:fs/promises")
const { readFileSync } = require("node:fs")
const path = require("node:path")

const started = Date.now()
const variant = process.env.S1_VARIANT ?? "bundled"
const root = path.join(app.getAppPath(), "dist", variant)
const out = process.env.S1_OUT
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
}

// `standard` gives the page a real origin, so 'self', workers and storage work.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
])
app.enableSandbox()
if (out) {
  app.commandLine.appendSwitch("js-flags", "--expose-gc")
  app.setPath("userData", process.env.S1_PROFILE)
}

app.whenReady().then(async () => {
  const { csp, text } = await import("../scripts/csp.mjs")
  const policy = text(csp(path.join(root, "index.html")))
  const notFound = []
  const outside = []
  protocol.handle("app", async (request) => {
    const url = new URL(request.url)
    const file = path.join(root, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname))
    if (url.host !== "unitex" || !file.startsWith(root + path.sep)) return new Response(null, { status: 403 })
    try {
      return new Response(await readFile(file), {
        headers: {
          "content-type": types[path.extname(file)] ?? "application/octet-stream",
          "content-security-policy": policy,
          "x-content-type-options": "nosniff",
        },
      })
    } catch {
      notFound.push(url.pathname)
      return new Response(null, { status: 404 })
    }
  })
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const ours = /^(app:\/\/unitex\/|data:|blob:)/.test(details.url)
    if (!ours) outside.push(details.url)
    done({ cancel: !ours })
  })
  const window = new BrowserWindow({
    width: 1200, height: 900, show: !out,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: Boolean(out), backgroundThrottling: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  await window.loadURL("app://unitex/" + (process.env.S1_QUERY ?? ""))
  if (!out) return

  const page = (code) => window.webContents.executeJavaScript(code)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const report = { variant, packaged: app.isPackaged, appPath: path.basename(app.getAppPath()), versions: process.versions, policy }
  try {
    Object.assign(report, await page("s1run"))
    report.sinceProcessStart = Date.now() - started
    report.seen = await page("({ origin: location.origin, secure: isSecureContext, require: typeof require, process: typeof process, module: typeof module })")
    const prefs = window.webContents.getLastWebPreferences()
    const status = readFileSync(`/proc/${window.webContents.getOSProcessId()}/status`, "utf8")
    report.renderer = {
      sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration,
      seccomp: /Seccomp:\s+(\d)/.exec(status)[1], noNewPrivs: /NoNewPrivs:\s+(\d)/.exec(status)[1], pidNamespaces: /NSpid:\s+(.*)/.exec(status)[1],
    }
    if (process.env.S1_PART !== "timing" && !report.crashed) {
      const contents = window.webContents
      // sendInputEvent does not reach a window that is never shown.
      contents.debugger.attach()
      const cdp = (method, params) => contents.debugger.sendCommand(method, params)
      await cdp("Emulation.setFocusEmulationEnabled", { enabled: true })
      const press = async (key, modifiers = 0) => {
        const event = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers }
        await cdp("Input.dispatchKeyEvent", { type: modifiers ? "rawKeyDown" : "keyDown", ...(modifiers ? {} : { text: key }), ...event })
        await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event })
      }
      const typeText = async (text) => { for (const c of text) await press(c) }
      const ends = () => page(`s1.value().endsWith("hello")`)
      const keys = (report.keys = {})
      await page("s1.focus()")
      await typeText("hello")
      keys.typed = await ends()
      await press("z", 2)
      keys.undone = !(await ends())
      await press("y", 2)
      keys.redone = await ends()
      await page("s1.takeOverUndo()")
      const before = await page("s1.value()")
      await press("z", 2)
      await press("y", 2)
      keys.replacedUndoCalled = await page("s1.calls.join()")
      keys.monacoLeftTextAlone = (await page("s1.value()")) === before
      await press("f", 2)
      await sleep(300)
      keys.findOpens = await page("s1.findVisible()")
      await writeFile(out.replace(/json$/, "png"), (await contents.capturePage()).toPNG())
      report.leak = []
      for (const kind of ["editor", "editor", "diff-detached", "diff-detached"]) {
        await page(`s1.leak(10, "${kind}")`)
        await page("(async () => { for (let i = 0; i < 4; i++) { gc(); await new Promise((r) => setTimeout(r, 60)) } })()")
        report.leak.push({ kind, ...(await page("s1.alive()")) })
      }
      report.finish = await page("s1.finish()")
      report.probe = (await page("s1.state()")).probe
    }
  } catch (e) {
    report.harness = String(e?.stack ?? e)
  }
  Object.assign(report, { outside, notFound })
  await writeFile(out, JSON.stringify(report, null, 1))
  app.exit(0)
})
app.on("window-all-closed", () => app.quit())

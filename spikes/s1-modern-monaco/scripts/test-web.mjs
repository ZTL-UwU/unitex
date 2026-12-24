// node scripts/test-web.mjs <variant> <chromium|firefox> [checks|leak|timing] [query]
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as playwright from "playwright"
import { csp, text } from "./csp.mjs"
import { serve } from "./serve.mjs"

const [variant = "bundled", name = "chromium", part = "checks", query = ""] = process.argv.slice(2)
const root = join(import.meta.dirname, "..")
const dir = join(root, "dist", variant)
const policy = csp(join(dir, "index.html"))
// Microsoft's package ships its icon font as a file.
if (variant === "monaco-editor") policy["font-src"].push("'self'")
const state = { policy: process.env.NO_CSP ? "" : text(policy), notFound: [] }
const server = await serve(dir, state)
const browser = await playwright[name].launch()
const out = { variant, browser: `${name} ${browser.version()}`, policy: state.policy }
try {
  const open = async (query) => {
    const context = await browser.newContext()
    const page = await context.newPage()
    const outside = []
    // Routing sees the page and its workers. Anything not ours is refused.
    await context.route("**", (route) => {
      const url = route.request().url()
      if (url.startsWith(server.url) || /^(data|blob):/.test(url)) return route.continue()
      outside.push(url)
      return route.abort()
    })
    await page.goto(server.url + "/" + query)
    const result = await page.evaluate(() => globalThis.s1run)
    return { context, page, outside, result }
  }
  if (part === "timing") {
    // Cold loads, each in a fresh profile, then one warm load.
    out.runs = []
    for (let i = 0; i < 5; i++) {
      state.bytes = 0
      const { context, page, result } = await open("?timing")
      out.runs.push(result.times)
      out.bytes = state.bytes
      if (i === 4) {
        await page.reload()
        out.warm = (await page.evaluate(() => globalThis.s1run)).times
      }
      await context.close()
    }
  } else {
    const { context, page, outside, result } = await open(query)
    Object.assign(out, { outside, notFound: state.notFound, bytes: state.bytes, ...result })
    out.playwrightWorkers = page.workers().map((w) => w.url())
    const s1 = (f, ...a) => page.evaluate(([f, a]) => globalThis.s1[f](...a), [f, a])
    if (part === "checks" && !result.crashed) {
      const keys = (out.keys = {})
      await s1("focus")
      await page.keyboard.type("hello")
      keys.typed = (await s1("value")).endsWith("hello")
      await page.keyboard.press("Control+z")
      keys.undone = !(await s1("value")).endsWith("hello")
      await page.keyboard.press("Control+y")
      keys.redone = (await s1("value")).endsWith("hello")
      await s1("takeOverUndo")
      const before = await s1("value")
      await page.keyboard.press("Control+z")
      await page.keyboard.press("Control+y")
      await page.keyboard.type("a b")
      await page.keyboard.press("ArrowLeft")
      await page.keyboard.type("c")
      keys.replacedUndoCalled = await page.evaluate(() => globalThis.s1.calls.join())
      keys.monacoLeftTextAlone = (await s1("value")).startsWith(before)
      await page.keyboard.press("Control+f")
      await page.waitForFunction(() => globalThis.s1.findVisible(), null, { timeout: 2000 }).catch(() => {})
      keys.findOpens = await s1("findVisible")
      mkdirSync(join(root, "results"), { recursive: true })
      await page.screenshot({ path: join(root, "results", `${variant}-${name}.png`) })
      await page.keyboard.press("Escape")
      out.finish = await s1("finish")
      out.warningsAtEnd = (await s1("state")).probe
    }
    if (part === "leak" && !result.crashed) {
      const cdp = name === "chromium" && (await context.newCDPSession(page))
      await cdp?.send?.("Performance.enable")
      out.leak = []
      // The first round of each kind warms caches up, the second one counts.
      for (const kind of ["editor", "editor", "diff", "diff", "diff-detached", "diff-detached"]) {
        await s1("leak", 10, kind)
        for (let i = 0; i < 3; i++) { await page.requestGC(); await page.waitForTimeout(100) }
        const alive = await s1("alive")
        const m = cdp ? Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])) : {}
        out.leak.push({ kind, ...alive, heapMB: m.JSHeapUsedSize && +(m.JSHeapUsedSize / 1e6).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners })
      }
      out.warningsAtEnd = (await s1("state")).probe
    }
    await context.close()
  }
} catch (e) {
  out.harness = String(e)
} finally {
  await browser.close()
  server.close()
}
mkdirSync(join(root, "results"), { recursive: true })
writeFileSync(join(root, "results", `${[variant, name, part, query.replace(/\W/g, "")].filter(Boolean).join("-")}.json`), JSON.stringify(out, null, 1))
report(out)

function report(o) {
  const probe = o.warningsAtEnd ?? o.probe
  const unique = (list) => [...new Set(list)]
  console.log(`\n### ${o.variant} ${o.browser} ${part} ${query}`)
  if (o.crashed || o.harness) console.log("CRASHED", o.crashed ?? "", o.harness ?? "")
  if (o.runs) return console.log("bytes", o.bytes, "\ncold", JSON.stringify(o.runs), "\nwarm", JSON.stringify(o.warm))
  for (const [k, v] of Object.entries(o.results ?? {})) console.log(v.ok === undefined ? "info" : v.ok ? "ok  " : "FAIL", k, v.ok && part !== "checks" ? "" : JSON.stringify(v.detail ?? (v.ok === undefined ? v : "")))
  console.log("times", JSON.stringify(o.times), "\nkeys", JSON.stringify(o.keys), "finish", JSON.stringify(o.finish), "bytes", o.bytes)
  for (const l of o.leak ?? []) console.log("leak", JSON.stringify(l))
  console.log("outside", JSON.stringify(o.outside), "404", JSON.stringify(o.notFound), "csp", JSON.stringify(probe?.csp), "real workers", JSON.stringify(o.playwrightWorkers))
  console.log("errors", probe?.errors.length, unique(probe?.errors ?? []).slice(0, 6), "warnings", unique(probe?.warnings ?? []).slice(0, 4))
  if (o.failed?.length || o.crashed || o.harness || o.outside?.length || probe?.csp.length || probe?.errors.length) process.exitCode = 1
}

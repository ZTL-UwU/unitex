// Tightens the policy one source at a time and shows what each one is for.
// node scripts/test-csp.mjs <variant> <chromium|firefox> [part of a case name]
import { join } from "node:path"
import * as playwright from "playwright"
import { csp, text } from "./csp.mjs"
import { serve } from "./serve.mjs"

const [variant = "bundled", name = "chromium", only = ""] = process.argv.slice(2)
const dir = join(import.meta.dirname, "../dist", variant)
const base = csp(join(dir, "index.html"))
const without = (key, source) => ({ ...base, [key]: base[key].filter((s) => !s.startsWith(source)).concat(base[key].length === 1 ? "'none'" : []) })
const cases = {
  "as recommended": base,
  "no 'wasm-unsafe-eval'": without("script-src", "'wasm-unsafe-eval'"),
  "no style 'unsafe-inline'": without("style-src", "'unsafe-inline'"),
  "style elements only": { ...without("style-src", "'unsafe-inline'"), "style-src-elem": ["'self'", "'unsafe-inline'"] },
  "style attributes only": { ...without("style-src", "'unsafe-inline'"), "style-src-attr": ["'unsafe-inline'"] },
  "no data: fonts": without("font-src", "data:"),
  "no data: images": without("img-src", "data:"),
  "no worker-src": without("worker-src", "'self'"),
  ...(variant === "vendor" ? { "no import map hash": without("script-src", "'sha256") } : {}),
  ...(name === "chromium" ? { "trusted types": { ...base, "require-trusted-types-for": ["'script'"], "trusted-types": ["'none'"] }, "trusted types, any policy name": { ...base, "require-trusted-types-for": ["'script'"], "trusted-types": ["*", "'allow-duplicates'"] } } : {}),
}
const state = {}
const server = await serve(dir, state)
const browser = await playwright[name].launch()
console.log(`### ${variant} ${name}`)
try {
  for (const [label, policy] of Object.entries(cases)) {
    if (!label.includes(only)) continue
    state.policy = text(policy)
    const context = await browser.newContext()
    const page = await context.newPage()
    const log = []
    page.on("console", (m) => /policy|worker/i.test(m.text()) && log.push(m.text().slice(0, 160)))
    await page.goto(server.url + "/?short")
    const r = await page.evaluate(() => Promise.race([globalThis.s1run, new Promise((r) => setTimeout(() => r({ crashed: "no result in 5 s", failed: [] }), 5000))]))
    const csp = (await page.evaluate(() => globalThis.s1csp?.())) ?? r.probe?.csp ?? []
    console.log(`\n${label}: failed ${JSON.stringify(r.failed)}${r.crashed ? " CRASH " + r.crashed.slice(0, 160) : ""}`)
    if (csp.length) console.log("  violations:", csp.length, JSON.stringify(csp.slice(0, 14)))
    if (r.probe?.warnings.length) console.log("  warnings:", r.probe.warnings.map((w) => w.slice(0, 110)))
    await context.close()
  }
} finally {
  await browser.close()
  server.close()
}

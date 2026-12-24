// The same checks against the Vite dev server, without a policy.
import { createServer } from "vite"
import { chromium } from "playwright"

process.env.VARIANT = "bundled"
const server = await createServer({ server: { port: 0, host: "127.0.0.1" }, logLevel: "warn" })
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const outside = []
  await page.route("**", (r) => {
    const u = r.request().url()
    if (u.startsWith(url) || /^(data|blob):/.test(u)) return r.continue()
    outside.push(u)
    return r.abort()
  })
  await page.goto(url)
  const r = await page.evaluate(() => globalThis.s1run)
  console.log("### dev server\nfailed", r.failed, r.crashed ?? "", "outside", outside, "errors", r.probe.errors, "worker", r.probe.workers.map((w) => [w.url, w.replies]), "times", JSON.stringify(r.times))
} finally {
  await browser.close()
  await server.close()
}

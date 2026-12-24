import { chromium } from "playwright"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { loadavg } from "node:os"
import { gzipSync } from "node:zlib"
const [v, mode = "probe"] = process.argv.slice(2)
const files = {
  "/worker.js": "worker.js",
  "/page.js": "page.js",
  "/cjk": "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
}
for (const name of ["LibertinusSerif-Regular", "LibertinusSerif-Bold", "NewCMMath-Regular"])
  files["/" + name] = execFileSync("kpsewhich", [name + ".otf"])
    .toString()
    .trim()
for (const name of ["cetz-0.3.4", "oxifmt-0.2.1"]) files["/" + name] = "/tmp/s5-" + name + ".tar.gz"
for (const p of ["renderer", "web-compiler"]) {
  const base = "node_modules/typst-ts-" + p + v + "/pkg/typst_ts_" + p.replace("-", "_")
  files["/" + p + ".js"] = base + ".mjs"
  files["/" + p + ".wasm"] = base + "_bg.wasm"
}
for (const p of ["fs/package", "fs/memory", "options.init"])
  files["/" + p + ".mjs"] = "node_modules/typst.ts" + v + "/dist/esm/" + p + ".mjs"
console.log(v, mode, loadavg())
if (mode === "sizes") {
  for (const [k, f] of Object.entries(files)) {
    const b = readFileSync(f)
    console.log(k, b.length, gzipSync(b, { level: 9 }).length)
  }
  process.exit()
}
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  let blocked = false
  console.log(browser.version())
  page.on("console", (msg) => console.log(msg.text().slice(0, 500)))
  page.on("pageerror", console.error)
  await page.context().route("**/*", (route) => {
    const { origin, pathname: p } = new URL(route.request().url())
    if (blocked || origin !== "http://localhost") return route.abort()
    if (p === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<canvas width="596" height="842"></canvas>',
      })
    if (!files[p]) return route.abort()
    return route.fulfill({
      path: files[p],
      contentType: p.endsWith("wasm")
        ? "application/wasm"
        : p.endsWith("js")
          ? "text/javascript"
          : "application/octet-stream",
    })
  })
  await page.goto("http://localhost")
  await page.exposeFunction("extract", (data) =>
    execFileSync("pdftotext", ["-", "-"], { input: Buffer.from(data) }).toString()
  )
  await page.exposeFunction("offline", () => {
    blocked = true
    return page.context().setOffline(true)
  })
  const samples = {}
  if (["probe", "nocjk"].includes(mode))
    for (const { folder } of JSON.parse(readFileSync("../samples/manifest.json")).samples.filter((x) =>
      x.id.startsWith("typst-")
    )) {
      const dir = "../samples/" + folder + "/"
      samples[folder] = Object.fromEntries(
        readdirSync(dir, { recursive: true })
          .filter((f) => statSync(dir + f).isFile())
          .map((f) => [f, readFileSync(dir + f).toString("base64")])
      )
    }
  const pdf = await Promise.race([
    new Promise((_, reject) => mode !== "stop" && page.once("pageerror", reject)),
    page.evaluate(async (args) => (await import("/page.js")).run(args), { mode, samples }),
  ])
  if (pdf) console.log(execFileSync("pdftotext", ["-", "-"], { input: Buffer.from(pdf) }).toString())
} finally {
  await browser.close()
}

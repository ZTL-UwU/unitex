// node r2c.mjs <chromium|firefox|webkit> <runs>: the preamble snapshot
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module"; import { execSync } from "node:child_process"
const require = createRequire(process.env.PW + "/package.json"), pw = require("playwright")
const R = path.resolve(import.meta.dirname, ".."), [name, n] = process.argv.slice(2)
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".html": "text/html", ".json": "application/json" }
const server = http.createServer((q, s) => { const f = path.join(R, path.normalize(q.url)); if (!/^\/(web|h|packs)\//.test(q.url) || !fs.existsSync(f)) return s.writeHead(404).end(); s.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" }); fs.createReadStream(f).pipe(s) }).listen(0, "127.0.0.1")
await new Promise((r) => server.on("listening", r))
const browser = await pw[name].launch(), page = await browser.newPage()
const tag = path.basename(path.dirname(path.dirname(pw[name].executablePath())))
const root = pw[name].executablePath().split("/ms-playwright/")[1].split("/")[0]
const rss = () => { let max = 0, all = 0; for (const p of fs.readdirSync("/proc")) if (/^\d+$/.test(p)) try { const c = fs.readFileSync(`/proc/${p}/cmdline`, "utf8"); let pid = +p, mine = false; while (pid > 1) { if (pid === process.pid) { mine = true; break } pid = +fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) \S /, "").split(" ")[0] } if (!mine || +p === process.pid) continue; const m = /^RssAnon:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/status`, "utf8")); const k = m ? +m[1] : 0; all += k; max = Math.max(max, k) } catch {} return [max / 1024, all / 1024] }
let peak = 0, sum = 0; const watch = setInterval(() => { const [m, a] = rss(); peak = Math.max(peak, m); sum = Math.max(sum, a) }, 500)
page.on("console", (m) => console.log("console", m.text()))
await page.goto(`http://127.0.0.1:${server.address().port}/web/index.html`)
const r = await page.evaluate((n) => new Promise((done) => { const w = new Worker("/h/r2w.js", { type: "module" }); w.onerror = (e) => done({ error: e.message }); w.onmessage = ({ data }) => done(data); w.postMessage({ n }) }), +n)
clearInterval(watch)
console.log(name, browser.version(), JSON.stringify(r), `largest process ${Math.round(peak)} MB, load ${fs.readFileSync("/proc/loadavg", "utf8").split(" ")[0]}`)
await browser.close(); server.close()

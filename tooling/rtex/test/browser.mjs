// Run in a fresh worker and browser per sample. Serve only the explicitly
// named local fixtures to the browser on the loopback interface.
import { createServer } from "node:http"
import { createReadStream, existsSync } from "node:fs"
import { join } from "node:path"
import * as playwright from "playwright"
const [out, fixtures, engine, name, mode, count, stop] = process.argv.slice(2)
const dir = import.meta.dirname
const paths = new Map()
function allow(folder, ...names) {
  for (const p of names) paths.set("/" + p, join(folder, p))
}
allow(
  join(dir, ".."),
  "test/mount.mjs",
  "test/worker.mjs",
  "test/replay.mjs",
  "test/book.mjs"
)
allow(join(dir, ".."), "pages.lua", "protocol.mjs", "sources.mjs")
allow(
  join(out, "../rtex/tex"),
  "rtex-dl.lua",
  "rtex-dl-walk.lua",
  "rtex-dl-fonts.lua"
)
allow(
  out,
  "live-lualatex.fmt",
  "live.mjs",
  "host.mjs",
  "host.wasm",
  "live.wasm",
  "all.wasm",
  "multi.wasm",
  "stack.wasm"
)
allow(join(out, ".."), "plain.wasm")
allow(fixtures, name + ".bin", name + ".json")
const server = createServer((req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html")
    return res.end("<!doctype html>")
  }
  const path = paths.get(req.url)
  if (!path || !existsSync(path)) {
    res.writeHead(404)
    return res.end()
  }
  if (path.endsWith(".mjs")) res.setHeader("Content-Type", "text/javascript")
  createReadStream(path).pipe(res)
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const variants =
  mode === "speed"
    ? ["host", "live", "record"]
    : mode === "variants"
      ? ["plain", "all", "live", "multi", "stack"]
      : ["record"]
try {
  for (let i = 0; i < (mode === "restore" ? 1 : +count); i++) {
    for (const v of i % 2 ? variants.toReversed() : variants) {
      const options =
        engine === "webkit" && process.env.WEBKIT_RUN
          ? { executablePath: process.env.WEBKIT_RUN }
          : {}
      const browser = await playwright[engine].launch(options)
      try {
        const page = await browser.newPage()
        await page.goto("http://127.0.0.1:" + server.address().port)
        const result = await page.evaluate(
          (opts) =>
            new Promise((resolve, reject) => {
              const worker = new Worker("/test/worker.mjs", { type: "module" })
              worker.onmessage = (e) => resolve(e.data)
              worker.onerror = (e) =>
                reject(Error(e.message + " " + e.filename + ":" + e.lineno))
              worker.postMessage(opts)
            }),
          {
            name,
            variant: v === "record" ? "live" : v,
            recording: v === "record",
            limit: +stop || Infinity,
            samples: mode === "restore" ? +count : 0,
          }
        )
        if (result.error) throw Error(result.error)
        console.log(
          JSON.stringify({
            engine,
            version: browser.version(),
            name,
            v,
            i,
            ...result,
          })
        )
      } finally {
        await browser.close()
      }
    }
  }
} finally {
  server.close()
}

import { createServer } from "node:http"
import { readFileSync, existsSync } from "node:fs"
import { extname, join } from "node:path"
import { gzipSync } from "node:zlib"

export const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm",
}
/** Static server for one build. `state.policy` can change between page loads. */
export async function serve(dir, state) {
  const cache = new Map()
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname)
    const file = join(dir, path === "/" ? "index.html" : path)
    if (!file.startsWith(dir) || !existsSync(file)) {
      state.notFound?.push(path)
      return res.writeHead(404).end()
    }
    if (!cache.has(file)) cache.set(file, gzipSync(readFileSync(file)))
    const body = cache.get(file)
    state.bytes = (state.bytes ?? 0) + body.length
    res.writeHead(200, {
      "content-type": types[extname(file)] ?? "application/octet-stream",
      "content-encoding": "gzip",
      "x-content-type-options": "nosniff",
      "cache-control": path === "/" ? "no-cache" : "public, max-age=31536000, immutable",
      ...(state.policy ? { "content-security-policy": state.policy } : {}),
    }).end(body)
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

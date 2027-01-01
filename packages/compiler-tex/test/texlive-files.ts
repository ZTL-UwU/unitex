import { appendFileSync, createReadStream, existsSync } from "node:fs"
import { join } from "node:path"

import type { Plugin } from "vite"

import { texliveVersion } from "../src/pinned.ts"

/**
 * A folder from tooling/texlive, or the few files of it that the tests need. To
 * choose those again, run the tests with that folder in `UNITEX_TEXLIVE_DIR` and
 * a new file in `UNITEX_TEXLIVE_LOG`, which then names them.
 */
const folder =
  process.env.UNITEX_TEXLIVE_DIR ?? join(import.meta.dirname, "texlive")

/** Serves the files of TeX Live as our server does. */
export const texliveFiles = (): Plugin => ({
  name: "texlive-files",
  configureServer({ middlewares }) {
    // The address after "?" comes only after some seconds.
    middlewares.use("/slow", (request, response) => {
      const location = decodeURIComponent(request.url!.split("?")[1]!)
      setTimeout(() => response.writeHead(307, { location }).end(), 5500)
    })
    // A server that has never heard of this engine.
    middlewares.use("/no-format", (request, response) => {
      const name = request.url!.slice(1)
      response.statusCode = name === texliveVersion ? 200 : 404
      response.end("{}")
    })
    middlewares.use("/api/v1/texlive", (request, response) => {
      const name = request.url!.slice(1)
      const file = join(folder, name)
      if (!/^[0-9a-f]{64}$/.test(name) || !existsSync(file)) {
        response.writeHead(404).end()
        return
      }
      const list = process.env.UNITEX_TEXLIVE_LOG
      if (list) appendFileSync(list, `${name}\n`)
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
      })
      createReadStream(file).pipe(response)
    })
  },
})

import { readFile } from "node:fs/promises"
import type { ServerResponse } from "node:http"
import { join } from "node:path"

import type { Connect, Plugin } from "vite"

/**
 * FOR DEVELOPMENT ONLY. TeX Live's files for LuaLaTeX, `/api/v1/texlive/`, come
 * from the folder in UNITEX_TEXLIVE_FOLDER, as on the server. See
 * docs/SELF_HOSTING.md.
 *
 * It is part of Vite's servers and not of the app: nothing of it is in a build.
 */
export function engineFiles(): Plugin {
  /** Tests have a folder of their own. */
  const { UNITEX_TEXLIVE_FOLDER } = process.env

  const sendTexlive = async (name: string, response: ServerResponse) => {
    const isName = /^[0-9a-f]{64}$/.test(name)
    const content =
      UNITEX_TEXLIVE_FOLDER && isName
        ? await readFile(join(UNITEX_TEXLIVE_FOLDER, name)).catch(() => null)
        : null
    response.statusCode = content ? 200 : 404
    response.setHeader("content-type", "application/octet-stream")
    if (content) {
      response.setHeader("cache-control", "max-age=31536000, immutable")
    }
    response.end(content)
  }

  const handle: Connect.NextHandleFunction = (request, response, next) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost")
    const [, name] = /^\/api\/v1\/texlive\/(.*)$/.exec(pathname) ?? []
    if (name === undefined) return next()
    void sendTexlive(name, response)
  }

  return {
    name: "unitex:engine-files",
    configureServer: ({ middlewares }) => void middlewares.use(handle),
    configurePreviewServer: ({ middlewares }) => void middlewares.use(handle),
  }
}

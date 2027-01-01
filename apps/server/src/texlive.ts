import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"

import type { Handlers } from "./api.ts"
import { createSteadyLinks, FOR_EVER } from "./blobs/index.ts"
import type { Config } from "./config.ts"
import { errorResponse } from "./http.ts"
import { createPackageSender } from "./package-routes.ts"
import { MAX_BYTES } from "./packages/download.ts"
import { createTexliveMirror } from "./packages/texlive.ts"

/**
 * If the apps get TeX Live's files past this server: where they all are, and
 * where each one is, with the seconds for which that stays so.
 */
export function texliveLinks(source: Config["texliveSource"]) {
  if (!source?.isDirect) return null
  const { from } = source
  if (typeof from !== "string") return createSteadyLinks(from)
  const base = `${from}/`
  return {
    base,
    to: async (hash: string) => ({ url: base + hash, seconds: 31536000 }),
  }
}

/**
 * realtime-tex asks for up to 7 files at once. So this is enough for a class
 * that opens a project at the same moment.
 */
const MAX_WAITING = 400

export function createTexliveRoute(
  { texliveFolder: folder, texliveSource }: Config,
  addressOf: (request: Request) => string
): Handlers["getTexliveObject"] {
  const links = texliveLinks(texliveSource)
  if (links) {
    return async ({ params: { hash } }) => {
      const { url, seconds } = await links.to(hash)
      return new Response(null, {
        status: 302,
        headers: {
          location: url,
          // The engines ask again for each file, and count on the browser.
          "cache-control": `public, max-age=${seconds}`,
        },
      })
    }
  }
  const mirror = texliveSource && createTexliveMirror(texliveSource)
  const send = createPackageSender(addressOf, undefined, MAX_WAITING)
  return async ({ request, outgoing, params: { hash } }) => {
    if (!folder && !mirror)
      return errorResponse("not-found", "TeX Live is not installed")
    return send(request, outgoing, async () => {
      if (mirror) {
        const result = await mirror(hash)
        if (result instanceof Response) return result
        return objectResponse(result.body, result.size)
      }
      // Only the checked SHA-256 reaches the disk. Never follow a link.
      const file = await open(
        join(folder!, hash),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ELOOP") return null
        throw error
      })
      const missing = () =>
        errorResponse("not-found", "No such TeX Live object")
      if (!file) return missing()
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > MAX_BYTES) {
          await file.close()
          return missing()
        }
        return objectResponse(
          file.readableWebStream({
            autoClose: true,
          }) as ReadableStream<Uint8Array>,
          stat.size
        )
      } catch (error) {
        await file.close()
        throw error
      }
    })
  }
}

function objectResponse(
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
  size: number
) {
  return new Response(body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(size),
      "cache-control": FOR_EVER,
    },
  })
}

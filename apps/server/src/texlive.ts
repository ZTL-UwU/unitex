import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"

import type { Handlers } from "./api.ts"
import { createSteadyLinks, FOR_EVER } from "./blobs/index.ts"
import type { Config } from "./config.ts"
import { errorResponse } from "./http.ts"
import { createFileSender } from "./send-files.ts"

/** Of one file, which are far smaller. */
export const MAX_BYTES = 32 * 2 ** 20

/**
 * Where the apps get TeX Live's files: where all of them are, and where each one
 * is, with the seconds for which that stays so.
 */
export function texliveLinks({ from }: NonNullable<Config["texliveSource"]>) {
  if (typeof from !== "string") return createSteadyLinks(from)
  const base = `${from}/`
  return {
    base,
    // Not longer, because the operator can move the files.
    to: async (hash: string, isAgain = false) => ({
      url: base + hash + (isAgain ? `?again=${Date.now()}` : ""),
      seconds: 3600,
    }),
  }
}

/**
 * The LaTeX engines ask for up to 7 files at once. So this is enough for a class
 * that opens a project at the same moment.
 */
const MAX_WAITING = 400

export function createTexliveRoute(
  { texliveFolder: folder, texliveSource }: Config,
  addressOf: (request: Request) => string
): Handlers["getTexliveObject"] {
  if (texliveSource) {
    const links = texliveLinks(texliveSource)
    return async ({ request, params: { hash } }) => {
      // The engines add this if what they got before did not work.
      const isAgain = new URL(request.url).searchParams.has("again")
      const { url, seconds } = await links.to(hash, isAgain)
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
  const send = createFileSender(addressOf, undefined, MAX_WAITING)
  return async ({ request, outgoing, params: { hash } }) => {
    if (!folder) return errorResponse("not-found", "TeX Live is not installed")
    return send(request, outgoing, async () => {
      // Only the checked SHA-256 reaches the disk. Never follow a link.
      const file = await open(
        join(folder, hash),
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
        const body = file.readableWebStream({ autoClose: true })
        return new Response(body as ReadableStream<Uint8Array>, {
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(stat.size),
            "cache-control": FOR_EVER,
          },
        })
      } catch (error) {
        await file.close()
        throw error
      }
    })
  }
}

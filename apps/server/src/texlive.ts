import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"

import type { Handlers } from "./api.ts"
import { errorResponse } from "./http.ts"
import { createPackageSender } from "./package-routes.ts"
import { MAX_BYTES } from "./packages/download.ts"

export const TEXLIVE_CACHE = "public, max-age=31536000, immutable"

export function createTexliveRoute(
  folder: string | undefined,
  addressOf: (request: Request) => string
): Handlers["getTexliveObject"] {
  const send = createPackageSender(addressOf)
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
        return new Response(
          file.readableWebStream({
            autoClose: true,
          }) as ReadableStream<Uint8Array>,
          {
            headers: {
              "content-type": "application/octet-stream",
              "content-length": String(stat.size),
              "cache-control": TEXLIVE_CACHE,
            },
          }
        )
      } catch (error) {
        await file.close()
        throw error
      }
    })
  }
}

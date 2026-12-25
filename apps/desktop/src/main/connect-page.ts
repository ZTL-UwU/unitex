import type { WebContents } from "electron"

import type { CompilerHost } from "./compilers.ts"
import { tell } from "./messages.ts"
import { createServerSockets, type ServerSockets } from "./server-sockets.ts"

/**
 * Calls `then` once, when the page is reloaded, its window closes or its process
 * ends. Returns what stops that.
 */
export function onceGone(page: WebContents, then: () => void): () => void {
  const stop = () => {
    page.off("did-navigate", gone)
    page.off("render-process-gone", gone)
    page.off("destroyed", gone)
  }
  const gone = () => {
    stop()
    then()
  }
  // Not when a file is saved or an address inside the app opens.
  page.on("did-navigate", gone)
  page.on("render-process-gone", gone)
  page.on("destroyed", gone)
  return stop
}

/** Gives each page something of its own, which ends with the page. */
function perPage<T>(create: (page: WebContents) => T, end: (it: T) => void) {
  const all = new Map<WebContents, T>()
  return {
    all: () => [...all.values()],
    of(page: WebContents): T {
      const known = all.get(page)
      if (known) return known
      const it = create(page)
      all.set(page, it)
      onceGone(page, () => {
        all.delete(page)
        end(it)
      })
      return it
    },
  }
}

/** Their builds end with the page too. */
export const connectCompilers = (host: CompilerHost) =>
  perPage(
    (page) =>
      host.connect((response) => {
        if (!page.isDestroyed()) tell(page, "compilerSaid", response)
      }),
    (connection) => void connection.end()
  )

export const connectSockets = ({
  originOf,
  open,
}: Pick<Parameters<typeof createServerSockets>[0], "originOf" | "open">) =>
  perPage<ServerSockets>(
    (page) =>
      createServerSockets({
        originOf,
        open,
        send: (said) => {
          if (!page.isDestroyed()) tell(page, "socketSaid", said)
        },
      }),
    (sockets) => sockets.end()
  )

import type { WebContents } from "electron"

import type { CompilerConnection, CompilerHost } from "./compilers.ts"
import { tell } from "./messages.ts"

/**
 * Gives each page a connection to the compilers. It ends with the page: when
 * that is reloaded, its window closes or its process ends, so do its builds.
 */
export function connectPage(host: CompilerHost) {
  const connections = new WeakMap<WebContents, CompilerConnection>()

  return (page: WebContents): CompilerConnection => {
    const known = connections.get(page)
    if (known) return known
    const connection = host.connect((response) => {
      if (!page.isDestroyed()) tell(page, "compilerSaid", response)
    })
    connections.set(page, connection)
    const end = () => {
      page.off("did-navigate", end)
      page.off("render-process-gone", end)
      page.off("destroyed", end)
      connections.delete(page)
      void connection.end()
    }
    // Not when a file is saved or an address inside the app opens.
    page.on("did-navigate", end)
    page.on("render-process-gone", end)
    page.on("destroyed", end)
    return connection
  }
}

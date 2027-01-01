import { CompilerError } from "@unitex/compiler-api"

import { typstSites } from "./policy.ts"

/**
 * Makes a URL absolute. Throws if it is neither on the page's own origin nor one
 * of the sites that Typst's files come from.
 */
export function knownUrl(url: string): string {
  const { protocol, host, href } = new URL(url, location.href)
  const isOwn = protocol === location.protocol && host === location.host
  if (!isOwn && !typstSites.some((site) => href.startsWith(site))) {
    const detail = `Neither on this page's origin nor a known site: ${href}`
    throw new CompilerError({ reason: "usage", detail })
  }
  return href
}

/** The same for a folder. It ends with a slash. */
export const knownFolder = (url: string): string =>
  knownUrl(url.replace(/\/?$/, "/"))

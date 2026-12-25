import { CompilerError } from "@unitex/compiler-api"

/** Makes a URL absolute. Throws if it is not on the page's own origin. */
export function ownUrl(url: string): string {
  const { protocol, host, href } = new URL(url, location.href)
  if (protocol !== location.protocol || host !== location.host) {
    const detail = `Not on this page's origin: ${href}`
    throw new CompilerError({ reason: "usage", detail })
  }
  return href
}

/** The same for a folder. It ends with a slash. */
export const ownFolder = (url: string): string =>
  ownUrl(url).replace(/\/?$/, "/")

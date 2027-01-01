/** `localhost` never leaves the computer: Chromium does not look it up. */
const isThisComputer = ({ hostname }: URL) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname)

/** Whether nobody on the way can read what goes there. */
export const isPrivate = (url: URL) =>
  url.protocol === "https:" || (url.protocol === "http:" && isThisComputer(url))

/**
 * Whether the server of `address` may send the app to `link` for a file. People
 * trust it to choose the address, but not to let others read on the way.
 */
export function isLinkFrom(address: string, link: URL): boolean {
  const isSecure = new URL(address).protocol === "https:"
  return isSecure ? link.protocol === "https:" : isPrivate(link)
}

const longest = 2000

/** Reads the address of a server as people write it, or a link to it. */
export function parseServerAddress(
  text: string
): { origin: string } | { problem: "address" | "insecure" } {
  const written = text.trim()
  if (written.length > longest) return { problem: "address" }
  let url: URL | null
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(written)) url = URL.parse(written)
  // Such as http:/papers.example, which would become https://http.
  else if (/^https?:/i.test(written)) url = null
  else {
    const secure = URL.parse(`https://${written}`)
    // A server that someone tries on their own computer mostly has no
    // certificate.
    url =
      secure && isThisComputer(secure) ? URL.parse(`http://${written}`) : secure
  }
  const isWebsite = url?.protocol === "https:" || url?.protocol === "http:"
  // Such as https://bank.example@evil.example, which is made to deceive.
  if (!url?.hostname || !isWebsite || url.username || url.password) {
    return { problem: "address" }
  }
  return isPrivate(url) ? { origin: url.origin } : { problem: "insecure" }
}

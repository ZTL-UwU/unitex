/**
 * Links come from documents, and documents from other people. So this decides
 * what may leave the app, and how it reads.
 */
export type Link =
  | {
      kind: "website"
      address: string
      /** Its origin, such as `https://example.com:8080`. */
      site: string
    }
  | { kind: "mail"; address: string }

/** Windows opens little more. Links in a paper are far shorter. */
const longest = 2000

/** What a link would open, or null if it may not. */
export function parseLink(text: string): Link | null {
  if (text.length > longest) return null
  const url = URL.parse(text)
  if (!url) return null
  const link =
    url.protocol === "mailto:"
      ? parseMail(url)
      : url.protocol === "https:" || url.protocol === "http:"
        ? parseWebsite(url)
        : null
  // Then nothing in it can turn the text around or look like another letter:
  // `URL` escapes those, and writes other alphabets in host names as `xn--`.
  const isPlain = link && /^[\x21-\x7e]+$/.test(link.address)
  return isPlain && link.address.length <= longest ? link : null
}

function parseWebsite(url: URL): Link | null {
  // Such as https://bank.example@evil.example, which is made to deceive.
  if (url.username || url.password) return null
  return { kind: "website", address: url.href, site: url.origin }
}

/**
 * Only people, a subject and a text. Some mail programs also know `attach`,
 * which takes a file, and nobody might notice `bcc`.
 */
function parseMail({ pathname, search }: URL): Link | null {
  try {
    const people = pathname
      .split(",")
      .map((it) => decodeURIComponent(it).trim())
    if (!people.every((it) => /^\w[\w.+'-]*@\w[\w.-]*$/.test(it))) return null
    const fields = new Map<string, string>()
    // Not `URLSearchParams`, which makes a space of a plus sign.
    for (const field of search.slice(1).split("&")) {
      const [name, ...value] = field.split("=")
      fields.set(name!.toLowerCase(), decodeURIComponent(value.join("=")))
    }
    const subject = (fields.get("subject") ?? "").replace(/\p{Cc}+/gu, " ")
    const body = (fields.get("body") ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[^\P{Cc}\n\t]/gu, "")
      .replaceAll("\n", "\r\n")
    const query = [
      subject && `subject=${encode(subject)}`,
      body && `body=${encode(body)}`,
    ].filter(Boolean)
    const address = `mailto:${people.map(encode).join(",").replaceAll("%40", "@")}`
    return {
      kind: "mail",
      address: query.length > 0 ? `${address}?${query.join("&")}` : address,
    }
  } catch {
    // Percent signs that are no escapes.
    return null
  }
}

/** Also quotes, which some mail programs read as the end of the text. */
const encode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )

/** For showing: a long address without its middle. The site stays whole. */
export function shorten(address: string, site: string): string {
  const start = address.slice(0, site.length + 100)
  const end = address.slice(-60)
  return start.length + end.length < address.length
    ? `${start}…${end}`
    : address
}

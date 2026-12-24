import type { PageBox, PageLocation } from "@unitex/compiler-api"

export interface PageLink {
  box: Omit<PageBox, "page">
  to:
    | { url: string }
    | { destination: string }
    | { location: PageLocation }
    /** A PDF's own description of a place. */
    | { pdf: unknown[] }
}

const allowed = new Set(["http:", "https:", "mailto:"])

/**
 * The address if a link may open it, otherwise null. Links come from other
 * people's documents, so a script or a file must not get through.
 */
export function safeUrl(url: string): string | null {
  const parsed = URL.parse(url)
  return parsed && allowed.has(parsed.protocol) ? parsed.href : null
}

const number = "(-?[\\d.]+)"
const internal = new RegExp(
  `^handleTypstLocation\\(this, ${number}, ${number}, ${number}\\); return false$`
)
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
}
const unescape = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return entities[name] ?? all
    const code = dec ? Number(dec) : Number.parseInt(hex, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/**
 * Reads the links from the HTML that typst.ts makes for a page. The HTML never
 * gets into the page, because the document's author controls parts of it.
 */
export function typstLinks(html: string): PageLink[] {
  const links: PageLink[] = []
  for (const [, attributes] of html.matchAll(
    /<a class="typst-content-link"([^<>]*)>/g
  )) {
    const get = (name: string) =>
      new RegExp(` ${name}="([^"]*)"`).exec(attributes!)?.[1]
    const length = (name: string) =>
      Number(
        new RegExp(`[ "]${name}: calc\\([^*]*\\* ${number}\\)`).exec(
          attributes!
        )?.[1]
      )
    const box = {
      x: length("left"),
      y: length("top"),
      width: length("width"),
      height: length("height"),
    }
    if (!Object.values(box).every(Number.isFinite)) continue

    const place = internal.exec(get("onclick") ?? "")
    if (place) {
      const [page, x, y] = place.slice(1).map(Number)
      links.push({ box, to: { location: { page: page! - 1, x: x!, y: y! } } })
      continue
    }
    const url = unescape(get("href") ?? "")
    if (url && url !== "#") links.push({ box, to: { url } })
  }
  return links
}

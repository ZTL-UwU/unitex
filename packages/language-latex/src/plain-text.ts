/** Combining characters for `\'e`, `\"{o}` and the like. */
const accents: Record<string, string> = {
  "`": "\u0300",
  "'": "\u0301",
  "^": "\u0302",
  "~": "\u0303",
  "=": "\u0304",
  u: "\u0306",
  ".": "\u0307",
  '"': "\u0308",
  r: "\u030a",
  H: "\u030b",
  v: "\u030c",
  d: "\u0323",
  c: "\u0327",
  k: "\u0328",
  b: "\u0331",
}
const letters: Record<string, string> = {
  ss: "ß",
  ae: "æ",
  AE: "Æ",
  oe: "œ",
  OE: "Œ",
  aa: "å",
  AA: "Å",
  o: "ø",
  O: "Ø",
  l: "ł",
  L: "Ł",
  i: "ı",
  j: "ȷ",
  TeX: "TeX",
  LaTeX: "LaTeX",
}

/** What a reader sees of a short piece of LaTeX, roughly and in one line. */
export function plainText(latex: string, limit = 200): string {
  const text = latex
    .slice(0, limit * 4)
    .replace(/(?<!\\)%[^\n]*\n?\s*/g, "")
    // Things that print nothing here.
    .replace(
      /\\(?:label|index|footnote|protect|thanks|[a-z]*cite[a-z]*)\*?(?![a-zA-Z])\s*(?:\[[^\]]*\]\s*)*(?:\{[^{}]*\})?/g,
      ""
    )
    .replace(
      /\\(?:([`'^~=."])\s*|([uvHcdbkr])(?:\s+|(?=\{)))(?:\{\\?(\p{L})\}|\\?(\p{L}))/gu,
      (_, mark: string, name: string, inside: string, bare: string) =>
        ((inside ?? bare) + accents[mark ?? name]).normalize("NFC")
    )
    .replace(
      /\\([a-zA-Z]+)(?:\{\}|\s+|(?![a-zA-Z]))/g,
      (_, name: string) => letters[name] ?? " "
    )
    .replace(/\\([^a-zA-Z\s])/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/~|---?/g, (match) => (match === "~" ? " " : "–"))
  return shorten(text, limit)
}

/** One line, without a cut inside a character of two units. */
export function shorten(text: string, limit: number): string {
  // The last are marks that turn the direction of what follows.
  const line = text
    .replace(/[\s\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .trim()
  if (line.length <= limit) return line
  return (
    line
      .slice(0, limit)
      .replace(/[\ud800-\udbff]$/, "")
      .trimEnd() + "…"
  )
}

/**
 * For Markdown. The text can come from strangers, so nothing in it may become
 * a link, a picture or a heading: every sign that Markdown knows is escaped.
 */
export const escapeMarkdown = (text: string): string =>
  shorten(text, 400).replace(/[!-/:-@[-`{-~]/g, "\\$&")

/** As code. The fence is longer than any inside. */
export function markdownCode(text: string): string {
  const line = shorten(text, 400)
  const longest = Math.max(
    0,
    ...Array.from(line.matchAll(/`+/g), ([ticks]) => ticks.length)
  )
  const fence = "`".repeat(longest + 1)
  return `${fence} ${line} ${fence}`
}

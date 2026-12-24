/**
 * The characters of one font, as Typst keeps them: how many code points it does
 * not have, how many it has after those, and so on.
 */
export type Runs = number[]

/** Which characters a set of fonts has. */
export class Coverage {
  readonly #has = new Uint8Array(0x110000)

  constructor(fonts: Iterable<Runs>) {
    for (const runs of fonts) {
      let at = 0
      for (const [i, length] of runs.entries()) {
        if (i % 2 === 1) this.#has.fill(1, at, at + length)
        at += length
      }
    }
  }

  has(codePoint: number): boolean {
    return this.#has[codePoint] === 1
  }
}

/** The first character of its kind that no font has. */
export interface Gap {
  /** Such as "Thai", or null for one that no list here names. */
  kind: string | null
  char: string
  /** From 1, in UTF-16 code units, as everywhere. */
  line: number
  column: number
  endColumn: number
}

export const cjk = "Chinese, Japanese and Korean"

/** Only for the message. What is missing comes from the fonts themselves. */
const kinds: [name: string, pattern: RegExp][] = [
  [cjk, /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{sc=Hangul}]/u],
  [
    "emoji",
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}]/u,
  ],
  ...[
    ...["Arabic", "Armenian", "Bengali", "Cyrillic", "Devanagari", "Ethiopic"],
    ...["Georgian", "Greek", "Gujarati", "Gurmukhi", "Hebrew", "Kannada"],
    ...["Khmer", "Lao", "Latin", "Malayalam", "Mongolian", "Myanmar", "Oriya"],
    ...["Sinhala", "Syriac", "Tamil", "Telugu", "Thaana", "Thai", "Tibetan"],
  ].map((name): [string, RegExp] => [
    name,
    new RegExp(`\\p{Script=${name}}`, "u"),
  ]),
]

/** What shows nothing by itself, so that no font needs it. */
const invisible =
  /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}]/u

/** Characters that Typst source spells in ASCII: `#emoji.rocket`, `\u{1f680}`. */
const spelled = /\\u\{([\da-fA-F]{1,6})\}|\bemoji\.[a-z]/g

/** The first gap of each kind. Fast, because it runs with every key. */
export function findGaps(
  text: string,
  coverage: Coverage,
  isTypst: boolean
): Gap[] {
  const first = new Map<
    Gap["kind"],
    { codePoint: number; start: number; length: number }
  >()
  const seen = new Map<number, Gap["kind"] | undefined>()
  const check = (codePoint: number, start: number, length: number) => {
    if (coverage.has(codePoint)) return
    if (!seen.has(codePoint)) seen.set(codePoint, kindOf(codePoint, coverage))
    const kind = seen.get(codePoint)
    if (kind === undefined) return
    const other = first.get(kind)
    if (!other || start < other.start) {
      first.set(kind, { codePoint, start, length })
    }
  }

  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 0x80) continue
    const codePoint = text.codePointAt(i)!
    const length = codePoint > 0xffff ? 2 : 1
    check(codePoint, i, length)
    i += length - 1
  }
  if (isTypst) {
    for (const { 0: match, 1: hex, index } of text.matchAll(spelled)) {
      const codePoint = hex ? parseInt(hex, 16) : grinning
      if (codePoint <= 0x10ffff) check(codePoint, index, match.length)
    }
  }

  return Array.from(first, ([kind, { codePoint, start, length }]) => {
    const char = String.fromCodePoint(codePoint)
    const { line, column } = locate(text, start)
    return { kind, char, line, column, endColumn: column + length }
  })
}

/** Stands for all of `#emoji`. */
const grinning = 0x1f600

/** Undefined if the character needs no font. */
function kindOf(
  codePoint: number,
  coverage: Coverage
): Gap["kind"] | undefined {
  const char = String.fromCodePoint(codePoint)
  if (invisible.test(char)) return undefined
  // Typst can put "é" together from its two parts.
  const parts = Array.from(char.normalize("NFD"), (part) =>
    part.codePointAt(0)!
  )
  if (parts.length > 1 && parts.every((part) => coverage.has(part))) {
    return undefined
  }
  return kinds.find(([, pattern]) => pattern.test(char))?.[0] ?? null
}

function locate(text: string, offset: number) {
  let line = 1
  let lineStart = 0
  for (const { 0: end, index } of text.matchAll(/\r\n|\r|\n/g)) {
    if (index >= offset) break
    line++
    lineStart = index + end.length
  }
  return { line, column: offset - lineStart + 1 }
}

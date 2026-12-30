import type { PageBox } from "@unitex/compiler-api"
import type { PageText } from "@unitex/preview"

/** A word in the source. */
export interface Token {
  text: string
  /** From 1. */
  line: number
  /** From 0. */
  start: number
  end: number
}
/** A word on the pages. Two boxes if it was divided at the end of a line. */
export interface Word {
  text: string
  boxes: PageBox[]
}

const pattern = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
const plain = (word: string) =>
  word.normalize("NFKC").replaceAll("\u00ad", "").toLowerCase()

const blank = (text: string) => text.replace(/[^\n]/g, " ")
/** Stands for a character of raw text, which no pattern may take away. */
const raw = "\ue000"
const keep = (text: string) => text.replace(/[^\n]/g, raw)
/**
 * Comments, from left to right with what only looks like one. That begins with
 * something else, and stays.
 */
const comments = {
  latex: /\\(?:url|nolinkurl|path|href)\{[^}\n]*\}|\\[^A-Za-z]|%.*/,
  typst: /(?<![a-z])[a-z]+:\/\/\S*|\\.|\/\*[^]*?(?:\*\/|$)|\/\/.*/,
}
/**
 * Raw text, after what begins it. Two backticks of Typst have nothing in them.
 * What nobody ended goes on to the end of the file. If it were no match, a file
 * with many of those would be read again for each.
 */
const raws = {
  latex:
    /(?<verb>\\(?:verb\*?|lstinline(?:\[[^\]\n]*\])?|mintinline(?:\[[^\]\n]*\])?\{[^}\n]*\}))(?:\{[^}\n]*\}|(?<mark>[^\sA-Za-z*{[])[^\n]*?\k<mark>)|(?<begin>\\begin\{(?<name>[vV]erbatim\*?|lstlisting|minted)\})[^]*?(?=\\end\{\k<name>\}|$)/,
  typst: /(?<fence>`{3,})(?!`)[^]*?(?:\k<fence>|$)|``|`[^`]*(?:`|$)/,
}
const scan = {
  latex: new RegExp(
    `${raws.latex.source}|(?<other>${comments.latex.source})`,
    "g"
  ),
  typst: new RegExp(
    `${raws.typst.source}|(?<other>${comments.typst.source})`,
    "g"
  ),
}
/** What leaves nothing on a page, not even something else. */
const silent = {
  latex: [
    /\\begin\{(comment|filecontents\*?)\}[^]*?(?:\\end\{\1\}|$)/g,
    /\\(?:label|index)\{[^}\n]*\}/g,
  ],
  typst: [/(?<=[\s\])])<[\w.:-]+>/g],
}
/** What never gets onto a page as it is written. The places stay the same. */
const unprinted = {
  latex: [
    /\\(?:begin|end|(?:eq|page|auto|c|C)?ref|(?:no)?cite[a-z]*|usepackage|documentclass|bibliography(?:style)?|input|include|vspace|hspace)\*?(?:\[[^\]\n]*\])*\{[^}\n]*\}/g,
    /\\includegraphics\*?(?:\[[^\]\n]*\])?\{[^}\n]*\}/g,
    /\\(?:[A-Za-z@]+|.)/g,
  ],
  typst: [
    /^[ \t]*#(?:let|import|include|set|show)\b.*/gm,
    /@[\w-]+(?:[.:][\w-]+)*/g,
  ],
}
export type Language = keyof typeof unprinted

const without = (source: string, patterns: readonly RegExp[]) =>
  patterns.reduce((text, pattern) => text.replace(pattern, blank), source)

function strip(
  source: string,
  language: Language,
  patterns: readonly RegExp[]
): string {
  const text = source.replace(scan[language], (text, ...rest) => {
    const { other, verb, begin } = rest.at(-1) as Record<string, string>
    if (other !== undefined)
      return /^(?:%|\/[/*])/.test(other) ? blank(other) : other
    const start = verb ?? begin ?? ""
    return start + keep(text.slice(start.length))
  })
  // The places are the same, so what is still there can be put back.
  return without(text, patterns).replace(
    new RegExp(raw, "g"),
    (_, at: number) => source[at]!
  )
}

/** The source without comments and the like. Commands and formulas stay. */
export const visible = (source: string, language: Language) =>
  strip(source, language, silent[language])

/** The source without what is only for the compiler. */
export const printed = (source: string, language: Language) =>
  strip(source, language, [...silent[language], ...unprinted[language]])

/** The words of a source file. */
export function tokensOf(source: string, language: Language): Token[] {
  return printed(source, language)
    .split("\n")
    .flatMap((line, i) =>
      Array.from(line.matchAll(pattern), (match) => ({
        text: plain(match[0]),
        line: i + 1,
        start: match.index,
        end: match.index + match[0].length,
      }))
    )
}

/** How wide letters are in most text fonts, in thousandths of their size. */
const widths = new Map(
  Object.entries({
    " .,ijltI:;'|!()[]-/": 280,
    frsJ: 370,
    acezy: 450,
    "mwMW\u2014": 780,
    "ABCDEFGHKLNOPQRSTUVXYZ&%": 670,
  }).flatMap(([letters, width]) =>
    Array.from(letters, (letter) => [letter, width] as const)
  )
)
const widthOf = (text: string) => {
  let width = 0
  for (const letter of text)
    width += widths.get(letter) ?? (letter > "\u2e80" ? 1000 : 500)
  return width
}

/** The words on the pages, in the order of the text. */
export function wordsOf(texts: readonly PageText[]): Word[] {
  const words: Word[] = []
  /** The word at the end of the last piece is not over, there is a hyphen. */
  let isOpen = false
  for (const { text, page, x, y, width, height } of texts) {
    // The fonts are not known here, and this is near enough.
    const scale = width / widthOf(text)
    for (const match of text.matchAll(pattern)) {
      const box = {
        page,
        x: x + scale * widthOf(text.slice(0, match.index)),
        y,
        width: scale * widthOf(match[0]),
        height,
      }
      const last = words.at(-1)
      const isRest =
        isOpen &&
        last !== undefined &&
        text.slice(0, match.index).trim() === "" &&
        last.boxes[0]!.y !== y
      if (isRest) {
        last.text += plain(match[0])
        last.boxes.push(box)
      } else words.push({ text: plain(match[0]), boxes: [box] })
      isOpen = false
    }
    if (/\p{L}[-\u00ad\u2010]\s*$/u.test(text)) isOpen = true
  }
  return words
}

/** So many words in a row are the same text, if it is there only once. */
const lengths = [4, 3, 2]
/** A single word has to be this close to others that were found. */
const near = 3

/**
 * Which word on the pages each word of the source became, or -1. Pages also have
 * words of their own, such as numbers and a table of contents, and floats are
 * elsewhere. So this looks for rows of words that are there only once on both
 * sides, and goes on from them. What is not clear is left out.
 */
export function matchWords(
  source: readonly string[],
  pages: readonly string[]
): Int32Array {
  const found = new Int32Array(source.length).fill(-1)
  const taken = new Uint8Array(pages.length)
  const isFree = (i: number, j: number) =>
    found[i] === -1 && taken[j] === 0 && source[i] === pages[j]
  const take = (i: number, j: number) => {
    found[i] = j
    taken[j] = 1
  }
  /** The equal words before and after. */
  const extend = (i: number, j: number) => {
    for (let k = 1; i >= k && j >= k && isFree(i - k, j - k); k++)
      take(i - k, j - k)
    for (let k = 1; isFree(i + k, j + k); k++) take(i + k, j + k)
  }

  for (const length of lengths) {
    const onPages = rowsOf(pages, length)
    for (const [row, i] of rowsOf(source, length)) {
      const j = onPages.get(row)
      if (i < 0 || j === undefined || j < 0) continue
      for (let k = 0; k < length; k++)
        if (isFree(i + k, j + k)) take(i + k, j + k)
      if (found[i] === j) extend(i, j)
      const end = length - 1
      if (found[i + end] === j + end) extend(i + end, j + end)
    }
  }

  // What is left between two that were found, in the same order.
  for (let i = 0; i < source.length; i++) {
    if (found[i] !== -1) continue
    let before = i - 1
    while (before >= 0 && i - before <= near && found[before] === -1) before--
    let after = i + 1
    while (after < source.length && after - i <= near && found[after] === -1)
      after++
    const from = found[before] ?? -1
    const to = found[after] ?? -1
    if (from < 0 || to < 0 || to <= from || to - from > 4 * near) continue
    for (let j = from + 1; j < to; j++) {
      if (!isFree(i, j)) continue
      take(i, j)
      break
    }
  }
  return found
}

/** Where each row of so many words begins, or -1 if it is there twice. */
function rowsOf(words: readonly string[], length: number): Map<string, number> {
  const rows = new Map<string, number>()
  for (let i = 0; i + length <= words.length; i++) {
    const row = words.slice(i, i + length).join(" ")
    rows.set(row, rows.has(row) ? -1 : i)
  }
  return rows
}

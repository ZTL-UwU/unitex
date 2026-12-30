import type {
  PageBox,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import {
  type GlyphTexts,
  textRows,
} from "@unitex/compiler-api/display-list/driver"
import type { ProjectPath } from "@unitex/project-model"

import { read, type Page } from "./pages.ts"
import type { LineRange } from "./runner.ts"

/** What jumps need. Ask for them again only when it changed. */
export interface JumpSource {
  pages: readonly Page[]
  texts: GlyphTexts
  /** The path in the project of a file in the engine, or null. */
  pathOf(name: string): ProjectPath | null
  /** The text of a file as the last compile saw it. */
  text(path: ProjectPath): string | undefined
}

/** A row of text on a page, in points. */
interface Row {
  x: number
  /** Its top. */
  y: number
  width: number
  height: number
}
interface Word extends Row {
  text: string
  row: Row
}
/** A word in the source. */
interface Token {
  text: string
  path: ProjectPath
  line: number
  column: number
}
type Pair = readonly [Token, Word]

/** More than this is not worth the time. Two full pages have 1,500 words. */
const maxCells = 4_000_000
/** Lines around one without a word of its own lead to it. */
const nearby = 3

/**
 * Finds places of the source on the pages and back. The engine says which lines
 * TeX read for each page. It does not say which line of a page comes from where,
 * so this compares the words of both.
 */
export class Jumps {
  readonly #source: JumpSource
  readonly #pairs = new Map<number, Pair[]>()
  readonly #words = new Map<number, Word[]>()

  constructor(source: JumpSource) {
    this.#source = source
  }

  /** The words that a source line became, best match first. */
  sourceToPage({ path, line, column = 1 }: SourceLocation): PageBox[] {
    let best: { distance: number; page: number; pairs: Pair[] } | null = null
    for (const page of this.#source.pages.keys()) {
      if (!this.#mayShow(page, path, line)) continue
      const own = this.#pairsOf(page).filter(([token]) => token.path === path)
      const distance = Math.min(
        ...own.map(([token]) => Math.abs(token.line - line))
      )
      if (distance > nearby || (best && distance >= best.distance)) continue
      const pairs = own.filter(
        ([token]) => Math.abs(token.line - line) === distance
      )
      best = { distance, page, pairs }
    }
    if (!best) return []
    const groups = new Map<Row, { x: number; end: number; distance: number }>()
    for (const [token, { row, x, width }] of best.pairs) {
      const inside = column - token.column
      const distance = Math.max(-inside, inside - token.text.length, 0)
      const old = groups.get(row)
      groups.set(row, {
        x: Math.min(old?.x ?? x, x),
        end: Math.max(old?.end ?? 0, x + width),
        distance: Math.min(old?.distance ?? Infinity, distance),
      })
    }
    const { page } = best
    return [...groups]
      .sort(([, a], [, b]) => a.distance - b.distance)
      .map(([{ y, height }, { x, end }]) => ({
        page,
        x,
        y,
        width: Math.max(end - x, 0),
        height: Math.max(height, 0),
      }))
  }

  pageToSource({ page, x, y }: PageLocation): SourceLocation | null {
    const away = (from: number, size: number, to: number) =>
      Math.max(from - to, to - from - size, 0)
    // Down counts more, because lines are wide and close to each other.
    const far = ({ row, ...word }: Word) =>
      4 * away(row.y, row.height, y) + away(word.x, word.width, x)
    let best: Pair | null = null
    for (const pair of this.#pairsOf(page))
      if (!best || far(pair[1]) < far(best[1])) best = pair
    if (!best) return null
    const [{ path, line, column }] = best
    return { path, line, column }
  }

  /** What was read for a page, and for the one before, whose rest is on it. */
  #linesOf(page: number): Map<string, LineRange> {
    const found = new Map<string, LineRange>()
    for (const number of [page - 1, page]) {
      for (const [name, range] of this.#source.pages[number]?.lines ?? []) {
        const old = found.get(name)
        found.set(name, {
          minLine: Math.min(old?.minLine ?? Infinity, range.minLine),
          maxLine: Math.max(old?.maxLine ?? 0, range.maxLine),
        })
      }
    }
    return found
  }

  #mayShow(page: number, path: ProjectPath, line: number): boolean {
    for (const [name, { minLine, maxLine }] of this.#linesOf(page)) {
      if (this.#source.pathOf(name) !== path) continue
      if (line >= minLine - nearby && line <= maxLine + nearby) return true
    }
    return false
  }

  #wordsOn(page: number): Word[] {
    let words = this.#words.get(page)
    if (words) return words
    const bytes = this.#source.pages[page]?.list
    const list = bytes ? read(bytes) : null
    words = !list
      ? []
      : textRows(list, list.other, this.#source.texts).flatMap((text) => {
          const { x, y, size, angle } = text
          const row = { x, y: y - size, width: 0, height: size * 1.25 }
          return text.words.flatMap(({ text, x: at, width }) =>
            Array.from(text.matchAll(wordPattern), (match): Word => {
              // As if all letters were equally wide: near enough for a click.
              const start = at + (width * match.index) / text.length
              return {
                ...row,
                row,
                text: plain(match[0]),
                x: x + start * Math.cos(angle),
                width: (width * match[0].length) / text.length,
              }
            })
          )
        })
    this.#words.set(page, words)
    return words
  }

  #pairsOf(page: number): Pair[] {
    let pairs = this.#pairs.get(page)
    if (pairs) return pairs
    const tokens: Token[] = []
    for (const [name, range] of this.#linesOf(page)) {
      const path = this.#source.pathOf(name)
      const text = path && this.#source.text(path)
      if (text) tokens.push(...tokensOf(text, path, range))
    }
    pairs = align(tokens, this.#wordsOn(page))
    this.#pairs.set(page, pairs)
    return pairs
  }
}

const wordPattern = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
/** Without most of too many marks, which would take long to sort. */
const plain = (word: string) =>
  word
    .replace(/(\p{M}{8})\p{M}+/gu, "$1")
    .normalize("NFKC")
    .toLowerCase()

/** The words of the source, without comments and the names of commands. */
function tokensOf(
  text: string,
  path: ProjectPath,
  { minLine, maxLine }: LineRange
): Token[] {
  const lines = text.split(/\r\n?|\n/).slice(minLine - 1, maxLine)
  return lines.flatMap((line, i) => {
    const visible = line
      .replace(/\\[A-Za-z@]+|\\./g, (command) => " ".repeat(command.length))
      .replace(/%.*/, "")
    return Array.from(visible.matchAll(wordPattern), (match) => ({
      text: plain(match[0]),
      path,
      line: minLine + i,
      column: match.index + 1,
    }))
  })
}

/** The longest list of equal words that has the same order on both sides. */
function align(tokens: Token[], words: Word[]): Pair[] {
  const width = words.length + 1
  if (tokens.length * width > maxCells) return []
  const lengths = new Uint16Array((tokens.length + 1) * width)
  const isSame = (i: number, j: number) => tokens[i]!.text === words[j]!.text
  for (let i = tokens.length - 1; i >= 0; i--) {
    for (let j = words.length - 1; j >= 0; j--) {
      const below = (i + 1) * width
      lengths[i * width + j] = isSame(i, j)
        ? lengths[below + j + 1]! + 1
        : Math.max(lengths[below + j]!, lengths[i * width + j + 1]!)
    }
  }
  const pairs: Pair[] = []
  for (let [i, j] = [0, 0]; i < tokens.length && j < words.length;) {
    if (isSame(i, j)) pairs.push([tokens[i++]!, words[j++]!])
    else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i++
    else j++
  }
  return pairs
}

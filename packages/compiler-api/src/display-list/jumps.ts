import type { ProjectPath } from "@unitex/project-model"

import type { PageBox, PageLocation, SourceLocation } from "../location.ts"
import { type DisplayList, type Line, spPerPoint } from "./format.ts"
import { readDisplayList } from "./read.ts"
import { type GlyphTexts, lineRows, type TextRow } from "./text.ts"

/** A piece of the source that rtex typesets on its own, such as a paragraph. */
export interface SourceUnit {
  path: ProjectPath
  /** Its first and last line, counting from 1. */
  first: number
  last: number
}

/** Where jumps get what they need. Ask for it again only when it changed. */
export interface JumpSource {
  /** By the number that lines have. */
  units: ReadonlyMap<number, SourceUnit>
  /**
   * TeX makes several paragraphs of some units, each with a number of its own.
   * This leads from their numbers to the one in `units`.
   */
  same?: ReadonlyMap<number, number>
  /** The text of a file as the last compile saw it. */
  text(path: ProjectPath): string | undefined
  /** The lists of every page, as in `drawnPageSchema`. */
  pages: readonly { parts: readonly JumpPart[] }[]
  texts: GlyphTexts
}
export interface JumpPart {
  list: Uint8Array
  rows: readonly { line: number; x: number; y: number }[] | null
  hidden: readonly number[]
  /** The unit of a list that is not a page, whose lines do not say it. */
  unit?: number
}

/** A line on a page, in points. */
interface Row {
  page: number
  unit: number | null
  x: number
  /** Its top. */
  y: number
  width: number
  height: number
  words(): Word[]
}
interface Word {
  text: string
  row: Row
  x: number
  width: number
}
/** A word in the source. */
interface Token {
  text: string
  line: number
  column: number
}
type Pair = readonly [Token, Word]

/** The lines around a unit that have no text of their own lead to it. */
const nearby = 3
/** More than this is not worth the time. A long paragraph has 500 words. */
const maxCells = 4_000_000

/**
 * Finds places of the source on the pages and back. rtex says which piece of the
 * source each line on a page is from. Within it, this compares the words.
 */
export class Jumps {
  private readonly source: JumpSource
  private readonly rows = new Map<number, Row[]>()
  private readonly pairs = new Map<number, Pair[]>()

  /** Reads nothing yet, so it is cheap to make one after every compile. */
  constructor(source: JumpSource) {
    this.source = source
  }

  /** The words that a source line became, best match first. */
  sourceToPage({ path, line, column }: SourceLocation): PageBox[] {
    const units = [...this.source.units]
      .filter(([, unit]) => unit.path === path)
      .map(([id, unit]) => ({ id, ...linesOf(unit) }))
      .map(({ id, first, last }) => ({
        id,
        distance: Math.max(first - line, line - last, 0),
        length: last - first,
      }))
      .filter(({ distance }) => distance <= nearby)
      // The nearest one, and of several around the line the innermost.
      .sort((a, b) => a.distance - b.distance || a.length - b.length)
    for (const { id, distance } of units) {
      const rows = this.rowsOf(id)
      if (rows.length === 0) continue
      const found = distance === 0 ? this.wordsOf(id, line, column) : []
      if (found.length > 0) return found
      const { first, last } = linesOf(this.source.units.get(id)!)
      const place = Math.min(
        Math.max((line - first) / (last - first + 1), 0),
        1
      )
      const row =
        rows[Math.min(Math.floor(place * rows.length), rows.length - 1)]!
      return [boxOf(row, row.x, row.width)]
    }
    return []
  }

  /** The words of one source line, in one box for each row that has some. */
  private wordsOf(id: number, line: number, column = 1): PageBox[] {
    const pairs = this.pairsOf(id).filter(([token]) => token.line === line)
    const groups = new Map<Row, { x: number; end: number; distance: number }>()
    for (const [token, { row, x, width }] of pairs) {
      const inside = column - token.column
      const distance = Math.max(-inside, inside - token.text.length, 0)
      const group = groups.get(row)
      groups.set(row, {
        x: Math.min(group?.x ?? x, x),
        end: Math.max(group?.end ?? 0, x + width),
        distance: Math.min(group?.distance ?? Infinity, distance),
      })
    }
    return [...groups]
      .sort(([, a], [, b]) => a.distance - b.distance)
      .map(([row, { x, end }]) => boxOf(row, x, end - x))
  }

  pageToSource({ page, x, y }: PageLocation): SourceLocation | null {
    const rows = this.rowsOn(page)
    const distance = (box: { x: number; width: number }) =>
      Math.max(box.x - x, x - box.x - box.width, 0)
    // Down counts more, because lines are wide and close to each other.
    const near = rows
      .map((row) => ({
        row,
        far: 4 * Math.max(row.y - y, y - row.y - row.height, 0) + distance(row),
      }))
      .sort((a, b) => a.far - b.far)
      .map(({ row }) => row)
    const [row] = near
    if (!row) return null
    const id =
      this.unitOf(row) ??
      near.map((other) => this.unitOf(other)).find((unit) => unit !== null)
    const unit = id === undefined ? undefined : this.source.units.get(id)
    if (!unit) return null

    const pairs =
      row.unit === null ? this.align(id!, row.words()) : this.pairsOf(id!)
    const onRow = pairs.filter(([, word]) => word.row === row)
    if (onRow.length > 0) {
      const [token] = onRow.reduce((best, pair) =>
        distance(pair[1]) < distance(best[1]) ? pair : best
      )
      return { path: unit.path, line: token.line, column: token.column }
    }
    const own = this.rowsOf(id!)
    const place = Math.max(own.indexOf(row), 0) / Math.max(own.length, 1)
    const { first, last } = linesOf(unit)
    const line = first + Math.floor(place * (last - first + 1))
    return { path: unit.path, line }
  }

  /**
   * The unit of a row. Footnotes and headers do not say it, but their words are
   * in one, which for a footnote is on the same page.
   */
  private unitOf(row: Row): number | null {
    if (row.unit !== null)
      return this.source.units.has(row.unit) ? row.unit : null
    const words = row.words()
    if (words.length === 0) return null
    const ids = new Set(this.rowsOn(row.page).map(({ unit }) => unit))
    let best: number | null = null
    let most = Math.max(1, words.length / 2)
    for (const id of ids) {
      if (id === null) continue
      const { length } = this.align(id, words)
      if (length > most) [best, most] = [id, length]
    }
    return best
  }

  private rowsOf(id: number): Row[] {
    return this.source.pages.flatMap((_, page) =>
      this.rowsOn(page).filter(({ unit }) => unit === id)
    )
  }

  private rowsOn(page: number): Row[] {
    let rows = this.rows.get(page)
    if (!rows) {
      const parts = this.source.pages[page]?.parts ?? []
      rows = parts.flatMap((part) => this.rowsIn(part, page))
      this.rows.set(page, rows)
    }
    return rows
  }

  private rowsIn(part: JumpPart, page: number): Row[] {
    const list = readDisplayList(part.list)
    const hidden = new Set(part.hidden)
    const { same } = this.source
    const unitOf = ({ unit }: Line) =>
      part.unit ?? (unit === null ? null : (same?.get(unit) ?? unit))
    const row = (line: Line, dx: number, dy: number): Row => {
      let words: Word[] | undefined
      const row: Row = {
        page,
        unit: unitOf(line),
        x: (line.x + dx) / spPerPoint,
        y: (line.baseline + dy - line.height) / spPerPoint,
        width: line.width / spPerPoint,
        height: (line.height + line.depth) / spPerPoint,
        words: () => (words ??= this.wordsIn(list, line, { dx, dy }, row)),
      }
      return row
    }
    return part.rows
      ? part.rows.flatMap(({ line: number, x, y }) => {
          const line = list.lines[number]
          return line ? [row(line, x - line.x, y - line.baseline)] : []
        })
      : list.lines.flatMap((line, i) =>
          hidden.has(i) ? [] : [row(line, 0, 0)]
        )
  }

  private wordsIn(
    list: DisplayList,
    line: Line,
    move: { dx: number; dy: number },
    row: Row
  ): Word[] {
    return lineRows(list, line, this.source.texts, move).flatMap((text) =>
      wordsIn(text).map((word) => ({ ...word, row }))
    )
  }

  private pairsOf(id: number): Pair[] {
    let pairs = this.pairs.get(id)
    if (!pairs) {
      const words = this.rowsOf(id).flatMap((row) => row.words())
      pairs = this.align(id, words)
      this.pairs.set(id, pairs)
    }
    return pairs
  }

  private align(id: number, words: Word[]): Pair[] {
    const unit = this.source.units.get(id)
    const text = unit && this.source.text(unit.path)
    return text ? align(tokensOf(text, unit), words) : []
  }
}

/** For a paragraph at the end of a file, rtex can give an end before its start. */
const linesOf = ({ first, last }: SourceUnit) => ({
  first: Math.max(first, 1),
  last: Math.max(first, last, 1),
})

const boxOf = ({ page, y, height }: Row, x: number, width: number) => ({
  page,
  x,
  y,
  width: Math.max(width, 0),
  height: Math.max(height, 0),
})

const wordPattern = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
/** Without most of too many marks, which would take long to sort. */
const plain = (word: string) =>
  word
    .replace(/(\p{M}{8})\p{M}+/gu, "$1")
    .normalize("NFKC")
    .toLowerCase()

function wordsIn({ words, x: left, angle }: TextRow) {
  return words.flatMap(({ text, x, width }) =>
    Array.from(text.matchAll(wordPattern), (match) => {
      // As if all letters were equally wide, which is near enough for a click.
      const start = x + (width * match.index) / text.length
      return {
        text: plain(match[0]),
        x: left + start * Math.cos(angle),
        width: (width * match[0].length) / text.length,
      }
    })
  )
}

/** The words of the source, without comments and the names of commands. */
function tokensOf(text: string, unit: SourceUnit): Token[] {
  const { first, last } = linesOf(unit)
  const lines = text.split(/\r\n?|\n/).slice(first - 1, last)
  return lines.flatMap((line, i) => {
    const visible = line
      .replace(/\\[A-Za-z@]+|\\./g, (command) => " ".repeat(command.length))
      .replace(/%.*/, "")
    return Array.from(visible.matchAll(wordPattern), (match) => ({
      text: plain(match[0]),
      line: first + i,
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

import {
  fontKey,
  glyphOf,
  glyphSize,
  type DisplayList,
  type Item,
  type Line,
  type ListFont,
  spPerPoint,
} from "./format.ts"
import { apply, identity, type Matrix, transformed } from "./geometry.ts"

/** A row of text to select, in points from the top-left corner of the page. */
export interface TextRow {
  /** The start of its baseline. */
  x: number
  y: number
  /** How far it is turned around that point, in radians. */
  angle: number
  /** The size of its largest font. */
  size: number
  words: TextWord[]
}

/** `x` counts along the row. Between two words there is a space. */
export interface TextWord {
  text: string
  x: number
  width: number
}

/** Smaller text, in points, cannot be seen, and nothing may be divided by 0. */
const minSize = 0.01
/** A gap of this part of the font's size separates words. */
const wordGap = 0.15
/** Glyphs belong to one row up to this distance, for fractions and indexes. */
const rowReach = 1
/** Large symbols hang from far above their row, but they come next in it. */
const symbolReach = 3

/** The accents that TeX's math and old fonts put over the next letter, as marks that join it. */
const marks = new Map([
  ["`", "\u0300"],
  ["´", "\u0301"],
  ["ˆ", "\u0302"],
  ["^", "\u0302"],
  ["˜", "\u0303"],
  ["~", "\u0303"],
  ["¯", "\u0304"],
  ["˘", "\u0306"],
  ["˙", "\u0307"],
  ["¨", "\u0308"],
  ["˚", "\u030a"],
  ["˝", "\u030b"],
  ["ˇ", "\u030c"],
])
/** Crosses out the next symbol. It has no width, so it is always one of these. */
const slash = "\u0338"

/** Marks without a place of their own. OpenType fonts have them for accents. */
const onlyMarks = /^[\p{Mn}\p{Me}]+$/u
/** So far from its letter a mark can be, in ems: slanted ones lean over. */
const markReach = 0.3
/** No letter has more. Many of them would take long to sort. */
const maxMarks = 8
const marked = /\P{M}\p{M}{1,8}/gu

/** What glyphs mean, by the key of their font. From `PreparedFont.text`. */
export type GlyphTexts = (key: string) => Readonly<Record<string, string>>

interface Glyph {
  text: string
  /** Along the row. */
  x: number
  end: number
  /** Down from the row's start. */
  y: number
  size: number
}

/** The text of a line, or of what is in none, moved by `dx` and `dy`. */
export function textRows(
  { fonts }: DisplayList,
  items: readonly Item[],
  texts: GlyphTexts,
  {
    dx = 0,
    dy = 0,
    baseline,
  }: { dx?: number; dy?: number; baseline?: number } = {}
): TextRow[] {
  const rows: TextRow[] = []
  let row: Row | null = null
  const finish = () => {
    if (row) rows.push(...row.finish())
    row = null
  }
  const saved: Matrix[] = []
  let matrix = identity

  for (const item of items) {
    const before = matrix
    if (item.type === "save") saved.push(matrix)
    else if (item.type === "restore") matrix = saved.pop() ?? identity
    else if (item.type === "matrix" || item.type === "transform")
      matrix = transformed(matrix, item)
    if (matrix !== before) {
      const isMoved = before.some((value, i) => i < 4 && value !== matrix[i])
      if (isMoved) finish()
    }
    if (item.type !== "glyphs") continue
    const font = fonts.get(item.font)!
    // A mirror image or a line on its side still reads along its baseline.
    const [stretch, size] = [
      Math.hypot(matrix[0], matrix[1]),
      (font.size * Math.hypot(matrix[2], matrix[3])) / spPerPoint,
    ]
    if (size < minSize) continue
    const meanings = texts(fontKey(font))
    const { glyphs } = item
    for (let i = 0; i < glyphs.length; i += glyphSize) {
      const text = glyphText(font, glyphs[i]!, glyphs[i + 1]!, meanings)
      if (!text) continue
      const [x, y] = apply(matrix, glyphs[i + 2]!, item.baseline)
      const place = [(x + dx) / spPerPoint, (y + dy) / spPerPoint] as const
      const width = (glyphs[i + 3]! * stretch) / spPerPoint
      if (!row?.takes(...place, size)) {
        finish()
        const angle = Math.atan2(matrix[1], matrix[0])
        const isFirst = rows.length === 0 && baseline !== undefined
        const hasMain = isFirst && angle === 0 && hasGlyphAt(items, baseline)
        const base = hasMain ? (baseline + dy) / spPerPoint : place[1]
        row = new Row(place[0], base, angle)
      }
      ;(row as Row).add(text, ...place, width, size)
    }
  }
  finish()
  return rows
}

const hasGlyphAt = (items: readonly Item[], baseline: number) =>
  items.some((item) => item.type === "glyphs" && item.baseline === baseline)

/** The rows of a whole list, where its lines are on the page. */
export const lineRows = (
  list: DisplayList,
  line: Line,
  texts: GlyphTexts,
  move?: { dx: number; dy: number }
) => textRows(list, line.items, texts, { ...move, baseline: line.baseline })

class Row {
  private readonly x: number
  private readonly y: number
  private readonly angle: number
  private readonly glyphs: Glyph[] = []
  private size = 0
  private end = 0

  constructor(x: number, y: number, angle: number) {
    this.x = x
    this.y = y
    this.angle = angle
  }

  /** Along and down from the start. */
  private local(x: number, y: number): [number, number] {
    const [cos, sin] = [Math.cos(this.angle), Math.sin(this.angle)]
    const [dx, dy] = [x - this.x, y - this.y]
    return [dx * cos + dy * sin, dy * cos - dx * sin]
  }

  takes(x: number, y: number, size: number): boolean {
    const [along, down] = this.local(x, y)
    const reach = Math.max(this.size, size)
    if (Math.abs(down) <= rowReach * reach) return true
    const gap = along - this.end
    return (
      Math.abs(down) <= symbolReach * reach &&
      gap > -0.1 * reach &&
      gap < 2 * reach
    )
  }

  add(text: string, x: number, y: number, width: number, size: number): void {
    const [along, down] = this.local(x, y)
    this.glyphs.push({ text, x: along, end: along + width, y: down, size })
    this.size = Math.max(this.size, size)
    this.end = along + width
  }

  finish(): TextRow[] {
    const words: TextWord[] = []
    let last: Glyph | undefined
    let mark = ""
    /** Combining marks before their letter, and how many the last one has. */
    let ahead: Glyph[] = []
    let count = 0
    /** The first glyph from here on that is no such mark. */
    let base = 0
    const { glyphs } = this
    for (const [i, glyph] of glyphs.entries()) {
      const next = glyphs[i + 1]
      const isOver =
        next !== undefined &&
        next.x < glyph.end - 0.05 * glyph.size &&
        next.end > glyph.x
      const isMark = marks.has(glyph.text) && isOver
      if (isMark || (glyph.text === slash && next)) {
        // Of several, the outermost one comes first.
        if (mark.length < maxMarks) {
          mark = (marks.get(glyph.text) ?? slash) + mark
        }
        continue
      }
      const word = words.at(-1)
      if (onlyMarks.test(glyph.text)) {
        // TeX puts it after its letter, or before if an accent has an accent.
        while (base <= i || onlyMarks.test(glyphs[base]?.text ?? "")) base++
        const [before, after] = [last, glyphs[base]].map((letter) =>
          letter ? apart(letter, glyph) : Infinity
        ) as [number, number]
        if (Math.min(before, after) > markReach * glyph.size) continue
        if (after < before) {
          if (ahead.length < maxMarks) ahead.push(glyph)
        } else if (count < maxMarks) {
          count += glyph.text.length
          word!.text += glyph.text
        }
        continue
      }
      // The lower ones are closer to the letter.
      const own = ahead.sort((a, b) => b.y - a.y).map(({ text }) => text)
      const text = glyph.text + own.join("") + mark
      mark = ""
      ahead = []
      count = 0
      const gap = last ? glyph.x - last.end : Infinity
      const near = wordGap * Math.min(glyph.size, last?.size ?? Infinity)
      if (word && Math.abs(gap) < near) {
        word.text += text
        word.width = Math.max(word.width, glyph.end - word.x)
      } else {
        words.push({ text, x: glyph.x, width: glyph.end - glyph.x })
      }
      last = glyph
    }
    if (words.length === 0) return []
    // TeX makes this arrow from a bar, which has the arrow's name, and a line.
    for (const word of words) {
      word.text = word.text
        .replaceAll("↦→", "↦")
        .replace(marked, (letter) =>
          letter.replace("ı", "i").replace("ȷ", "j").normalize("NFC")
        )
    }
    // Fractions and symbols may be the first, so where most of it is.
    const heights = new Map<number, number>()
    for (const { y } of glyphs) heights.set(y, (heights.get(y) ?? 0) + 1)
    const [down] = [...heights].reduce((a, b) => (b[1] > a[1] ? b : a))
    const [cos, sin] = [Math.cos(this.angle), Math.sin(this.angle)]
    const [x, y] = [this.x - down * sin, this.y + down * cos]
    return [{ x, y, angle: this.angle, size: this.size, words }]
  }
}

/** How far one is beside the other, and 0 if it is over it. */
const apart = (a: Glyph, b: Glyph) => Math.max(a.x - b.end, b.x - a.end, 0)

const isPrivate = (character: number) =>
  character >= 0xf0000 || (character >= 0xe000 && character < 0xf900)

/** Letters that stand for others, which nobody would search for as they are. */
const styled = /[\ufb00-\ufb06\u{1d400}-\u{1d7ff}]/gu

function glyphText(
  font: ListFont,
  character: number,
  index: number,
  meanings: Readonly<Record<string, string>>
): string {
  const glyph = glyphOf(character, index)
  // Without a file, the number says nothing but the place in the font.
  const hasUnicode =
    font.filename !== "" &&
    character > 0x20 &&
    character <= 0x10ffff &&
    !isPrivate(character) &&
    !(character >= 0xd800 && character < 0xe000)
  const text = hasUnicode
    ? String.fromCodePoint(character)
    : (meanings[glyph] ?? "")
  // A name can be of any length. Real ligatures have a few letters.
  return text
    .slice(0, 16)
    .replace(styled, (letter) => letter.normalize("NFKC"))
    .trim()
}

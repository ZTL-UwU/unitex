import {
  commands,
  type DisplayList,
  fontKey,
  type Item,
  type Line,
  type ListFont,
  magic,
  revision,
  tags,
} from "./format.ts"
import { identity, type Matrix, transformed } from "./geometry.ts"

/**
 * Of 2,455 recorded lists, none had more than 90 KB, 4,900 records, 46 lines and
 * 14 images. These limits are far above that. With them, the slowest list we
 * could make took 1.6 s to draw, and most of that is for its images. A page with
 * more, such as a plot of many points, comes from the PDF.
 */
const maxSize = 1024 * 1024
const maxRecords = 25_000
const maxLines = 3000
const maxImages = 100
const maxText = 4096
/** TeX's longest length has 16,384 pt, so nothing is enlarged this much. */
const maxNumber = 1_000_000
/** The largest font that TeX makes: 2048 pt. */
const maxFontSize = 2048 * 65536

// Neither DOM nor Node types here. Both provide this.
declare class TextDecoder {
  constructor(encoding: "utf-8", options: { fatal: true })
  decode(bytes: Uint8Array): string
}

/**
 * Reads a list, and throws a `TypeError` if anything about it is not well
 * formed or is too large. It comes from an engine that ran an untrusted document,
 * so nothing else needs to look at the bytes, and what this returns has only
 * finite numbers, also where its matrices put things, and only names fonts that
 * are in it.
 */
export function readDisplayList(bytes: Uint8Array): DisplayList {
  return new Reader(bytes).read()
}

/**
 * Nothing shows a character of TeX's `\nullfont`, which is font 0. What another
 * font without a name looks like, only the PDF says.
 */
function dropFonts(items: Item[], nameless: ReadonlySet<number>): void {
  let count = 0
  for (const item of items) {
    const isKnown = item.type !== "glyphs" || !nameless.has(item.font)
    if (isKnown) items[count++] = item
    else if (item.font !== 0) items[count++] = { type: "unknown", what: "font" }
  }
  items.length = count
}

const malformed = (what: string) => new TypeError(`Malformed list: ${what}`)

type OpenLine = { -readonly [K in keyof Line]: Line[K] } & { items: Item[] }

class Reader {
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private readonly decoder = new TextDecoder("utf-8", { fatal: true })
  private at = 16
  /** The end of the present record. */
  private end = 0

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  read(): DisplayList {
    const { bytes, view } = this
    if (bytes.length < 16 || bytes.length > maxSize) throw malformed("size")
    if (view.getUint32(0, true) !== magic) throw malformed("start")
    if (view.getUint16(4, true) !== revision) throw malformed("revision")
    if (view.getUint32(8, true) !== bytes.length) throw malformed("length")
    const isPage = (view.getUint16(6, true) & 1) === 1

    let size: { width: number; height: number } | undefined
    const fonts = new Map<number, ListFont>()
    const images = new Map<number, { file: string; page: number }>()
    const flags: string[] = []
    const other: Item[] = []
    const lines: OpenLine[] = []
    let line: OpenLine | null = null
    let items = other
    const used = new Set<number>()
    /** Fonts of which the engine knows nothing. */
    const nameless = new Set<number>()
    /** Matrices that are open outside the lines. */
    let open = 0
    /** What the matrices amount to. Each line starts anew. */
    let matrix = identity
    let saved: Matrix[] = []
    let outside = { matrix, saved }
    let count = 0
    let drawn = 0

    for (;;) {
      if (++count > maxRecords) throw malformed("too many records")
      this.end = this.at + 5
      this.need(5)
      const tag = view.getUint8(this.at)
      const length = view.getUint32(this.at + 1, true)
      this.at += 5
      this.end = this.at + length
      this.need(length)
      if (tag === tags.end) break
      switch (tag) {
        case tags.meta: {
          const [width, height] = [this.int(), this.int()]
          this.skip(8)
          const [pageWidth, pageHeight] = [this.int(), this.int()]
          size = isPage
            ? { width: pageWidth, height: pageHeight }
            : { width, height }
          break
        }
        case tags.font: {
          const id = this.uint()
          const font = this.font()
          if (font) fonts.set(id, font)
          else nameless.add(id)
          break
        }
        case tags.flag:
          flags.push(this.text())
          break
        case tags.line: {
          if (line) throw malformed("a line in a line")
          if (lines.length === maxLines) throw malformed("too many lines")
          // Lines are drawn on their own, so this would not reach them.
          if (open > 0) other.push({ type: "unknown", what: "matrix" })
          this.skip(8)
          outside = { matrix, saved }
          ;[matrix, saved] = [identity, []]
          line = {
            x: this.int(),
            baseline: this.int(),
            width: this.int(),
            height: this.int(),
            depth: this.int(),
            unit: null,
            row: 0,
            items: (items = []),
          }
          break
        }
        case tags.lineUnit:
          if (!line) throw malformed("a unit without a line")
          line.unit = this.int()
          line.row = this.int()
          break
        case tags.lineEnd:
          if (!line) throw malformed("the end of no line")
          lines.push(line)
          line = null
          items = other
          ;({ matrix, saved } = outside)
          break
        case tags.glyphs:
          items.push(this.glyphs(used))
          break
        case tags.rule:
          items.push(this.box((box) => ({ type: "rule", ...box })))
          break
        case tags.image: {
          if (++drawn > maxImages) throw malformed("too many images")
          const index = this.int()
          items.push(this.box((box) => ({ type: "image", index, ...box })))
          break
        }
        case tags.imageInfo: {
          const index = this.uint()
          const page = this.uint()
          this.skip(4)
          images.set(index, { page: Math.max(page, 1), file: this.text() })
          break
        }
        case tags.color: {
          const command = this.byte()
          this.skip(1)
          const stack = this.short()
          const data = this.text()
          items.push({
            type: "color",
            stack,
            // What rtex's own hosts do with a command they do not know.
            command: commands[command] ?? (data.trim() ? "push" : "pop"),
            data,
          })
          break
        }
        case tags.matrix: {
          const operation = this.byte()
          const [x, y, data] = [this.int(), this.int(), this.text()]
          if (operation === 0 || operation === 2) {
            items.push({ type: operation === 0 ? "save" : "restore" })
            if (operation === 0) saved.push(matrix)
            else matrix = saved.pop() ?? identity
            if (!line) open = Math.max(0, open + 1 - operation)
          } else if (operation === 1) {
            const [a, b, c, d, ...more] = numbers(data)
            if (d === undefined || more.length > 0) {
              items.push({ type: "unknown", what: "matrix" })
              break
            }
            const item = {
              type: "matrix",
              x,
              y,
              matrix: [a!, b!, c!, d],
            } as const
            matrix = transformed(matrix, item)
            const isSane = matrix.slice(0, 4).every(isInRange)
            items.push(isSane ? item : { type: "unknown", what: "matrix" })
            if (!isSane) matrix = identity
          } else throw malformed("matrix")
          break
        }
        case tags.literal:
          items.push({ type: "unknown", what: "literal" })
          break
        case tags.unsupported:
          items.push({ type: "unknown", what: this.text() })
          break
        // Of no use to us, or newer than this.
        default:
      }
      this.at = this.end
    }

    if (this.at !== bytes.length) throw malformed("more after the end")
    if (line) throw malformed("a line without an end")
    if (!size || size.width < 0 || size.height < 0) throw malformed("no size")
    for (const id of used) {
      if (fonts.has(id)) nameless.delete(id)
      else if (!nameless.has(id)) throw malformed("a font is missing")
    }
    if (nameless.size > 0) {
      dropFonts(other, nameless)
      for (const { items } of lines) dropFonts(items, nameless)
    }
    // TeX makes virtual fonts from the glyphs of others, which we get instead.
    for (const id of fonts.keys()) if (!used.has(id)) fonts.delete(id)
    return { ...size, isPage, fonts, images, flags, other, lines }
  }

  private need(count: number): void {
    if (this.at + count > Math.min(this.end, this.bytes.length)) {
      throw malformed("cut off")
    }
  }
  private skip(count: number): void {
    this.need(count)
    this.at += count
  }
  private byte(): number {
    this.skip(1)
    return this.view.getUint8(this.at - 1)
  }
  private short(): number {
    this.skip(2)
    return this.view.getUint16(this.at - 2, true)
  }
  private int(): number {
    this.skip(4)
    return this.view.getInt32(this.at - 4, true)
  }
  private uint(): number {
    this.skip(4)
    return this.view.getUint32(this.at - 4, true)
  }
  private text(): string {
    const length = this.short()
    this.skip(length)
    if (length > maxText) throw malformed("a long text")
    const bytes = this.bytes.subarray(this.at - length, this.at)
    try {
      return this.decoder.decode(bytes)
    } catch {
      throw malformed("text")
    }
  }

  private box(
    make: (box: { x: number; y: number; width: number; height: number }) => Item
  ): Item {
    const [x, y, width, height] = [
      this.int(),
      this.int(),
      this.int(),
      this.int(),
    ]
    // Only a broken document has these, and what they look like is not clear.
    if (width < 0 || height < 0) return { type: "unknown", what: "size" }
    return make({ x, y, width, height })
  }

  /** Null for a font without a name and a size. */
  private font(): ListFont | null {
    const size = this.int()
    this.skip(2)
    const subfont = this.short()
    const [slant, extend, squeeze] = [this.int(), this.int(), this.int()]
    this.skip(4)
    const filename = this.text()
    this.text()
    const name = this.text()
    if (size === 0 && !filename && !name) return null
    if (size <= 0 || size > maxFontSize) throw malformed("the size of a font")
    return {
      size,
      subfont,
      slant,
      extend,
      squeeze,
      filename,
      name,
    }
  }

  private glyphs(used: Set<number>): Item {
    const font = this.uint()
    const [baseline, expansion, count] = [this.int(), this.int(), this.uint()]
    if (count * 16 !== this.end - this.at) throw malformed("glyphs")
    const glyphs = new Int32Array(count * 4)
    // Not a view of the bytes, because those need not be aligned.
    for (let i = 0; i < glyphs.length; i++, this.at += 4) {
      glyphs[i] = this.view.getInt32(this.at, true)
    }
    used.add(font)
    return { type: "glyphs", font, baseline, expansion, glyphs }
  }
}

const isInRange = (value: number) => Math.abs(value) <= maxNumber

/** The numbers of a short list of them. Empty if there is anything else. */
export function numbers(text: string): number[] {
  const words = text.trim().split(/\s+/)
  // No digit fits into two places of this, or it would take long to say no.
  if (!words.every((word) => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(word))) return []
  const values = words.map(Number)
  return values.every(isInRange) ? values : []
}

/** The fonts that a list needs, by key. */
export function fontsOf(list: DisplayList): Map<string, ListFont> {
  return new Map([...list.fonts.values()].map((font) => [fontKey(font), font]))
}

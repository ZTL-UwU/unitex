import { Budget } from "./budget.ts"
import {
  commands,
  type DisplayList,
  fontKey,
  type Form,
  glyphSize,
  type Item,
  type Line,
  type ListFont,
  magic,
  pathSteps,
  revision,
  tags,
} from "./format.ts"
import { cornersOf, identity, reachOf } from "./geometry.ts"
import { Drawing } from "./operators.ts"
import { maxNumber, readDictionary, Unsupported } from "./pdf-values.ts"
import { groupOf } from "./resources.ts"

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
/** Forms in each other. TikZ needs four for a shadow. */
const maxForms = 12
/** And those of them that are pictures of their own, as large as the page. */
const maxGroups = 4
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

/** A form whose records are being read. */
interface OpenForm {
  /** What it is in. */
  around: { items: Item[]; drawing: Drawing }
  items: Item[]
  drawing: Drawing
  /** Where the start of its group is in `items`. -1 if it is none. */
  group: number
  /** The mask that it becomes, or null if it is on the page. */
  mask: Form | null
  /** What blend modes in it mix with is not what a viewer draws it on. */
  isOpenGroup: boolean
}

function endForm(form: OpenForm): void {
  const { around, items, drawing, group, mask, isOpenGroup } = form
  if (drawing.isOpen) items.push({ type: "unknown", what: "an open form" })
  if (drawing.blends && isOpenGroup)
    items.push({ type: "unknown", what: "a blend mode in this group" })
  if (mask) return around.drawing.maskForm(mask)
  const start = items[group]
  if (start?.type === "group") {
    items[group] = { ...start, blends: drawing.blends }
    items.push({ type: "groupEnd" })
  } else if (drawing.blends) around.drawing.blends = true
  items.push({ type: "restore" })
}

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
    const { budget, corner } = this.paper(isPage)
    /** Follows the matrices, and what operators do. Each line starts anew. */
    const outside = new Drawing(other, budget, corner)
    let drawing = outside
    const forms: OpenForm[] = []
    const masks: Form[] = []
    const used = new Set<number>()
    /** Fonts of which the engine knows nothing. */
    const nameless = new Set<number>()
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
          if (line || forms.length > 0) throw malformed("a line in a line")
          if (lines.length === maxLines) throw malformed("too many lines")
          // Lines are drawn on their own, so this would not reach them.
          if (outside.isFelt) other.push({ type: "unknown", what: "matrix" })
          this.skip(8)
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
          drawing = new Drawing(items, budget, corner)
          break
        }
        case tags.lineUnit:
          if (!line) throw malformed("a unit without a line")
          line.unit = this.int()
          line.row = this.int()
          break
        case tags.lineEnd:
          if (!line || forms.length > 0) throw malformed("the end of no line")
          // The next line is drawn on its own too.
          if (drawing.hasOperators && drawing.isFelt)
            items.push({ type: "unknown", what: "operators" })
          lines.push(line)
          line = null
          items = other
          drawing = outside
          break
        case tags.glyphs: {
          const item = this.glyphs(used)
          drawing.other(true, item.glyphs.length / glyphSize)
          items.push(item)
          break
        }
        case tags.rule:
          drawing.other(false)
          items.push(this.box((box) => ({ type: "rule", ...box })))
          break
        case tags.image: {
          if (++drawn > maxImages) throw malformed("too many images")
          const index = this.int()
          drawing.other(false)
          items.push(this.box((box) => ({ type: "image", index, ...box })))
          break
        }
        case tags.picture: {
          if (++drawn > maxImages) throw malformed("too many images")
          drawing.other(false)
          const picture = this.box((box) => ({
            type: "image",
            index: 0,
            ...box,
          }))
          const page = this.uint()
          const file = this.text()
          const known = [...images].find(
            ([, image]) => image.file === file && image.page === page
          )
          const index = known?.[0] ?? images.size + 1
          images.set(index, { file, page })
          items.push(picture.type === "image" ? { ...picture, index } : picture)
          // Nobody looks for the pictures that masks need.
          if (forms.some(({ mask }) => mask))
            items.push({ type: "unknown", what: "an image in a mask" })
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
          // In these the engine says itself what colour comes next.
          if (forms.length > 0) items.push({ type: "unknown", what: "color" })
          drawing.texColor()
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
          drawing.other(false)
          if (operation === 0 || operation === 2) {
            items.push({ type: operation === 0 ? "save" : "restore" })
            if (operation === 0) drawing.save({ x, y })
            else drawing.restore({ x, y })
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
            const isSane = drawing.transform(item)
            items.push(isSane ? item : { type: "unknown", what: "matrix" })
          } else throw malformed("matrix")
          break
        }
        case tags.drawing: {
          const mode = this.byte()
          const position = { x: this.int(), y: this.int() }
          drawing.operators(mode, position, this.rest())
          break
        }
        case tags.resource:
          drawing.resource(this.text(), this.text(), this.data())
          break
        case tags.form: {
          if (forms.length === maxForms) throw malformed("too many forms")
          const form = this.form(items, drawing, budget)
          forms.push(form)
          const isLayer = ({ group, mask }: OpenForm) => group >= 0 || mask
          if (forms.filter(isLayer).length > maxGroups)
            throw malformed("too many groups")
          if (form.mask) masks.push(form.mask)
          ;({ items, drawing } = form)
          break
        }
        case tags.formEnd: {
          const form = forms.pop()
          if (!form) throw malformed("the end of no form")
          endForm(form)
          ;({ items, drawing } = form.around)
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
    if (line || forms.length > 0) throw malformed("no end of a part")
    if (outside.hasPath) other.push({ type: "unknown", what: "path" })
    if (!size || size.width < 0 || size.height < 0) throw malformed("no size")
    for (const id of used) {
      if (fonts.has(id)) nameless.delete(id)
      else if (!nameless.has(id)) throw malformed("a font is missing")
    }
    if (nameless.size > 0) {
      dropFonts(other, nameless)
      for (const { items } of lines) dropFonts(items, nameless)
      for (const { items } of masks) dropFonts(items as Item[], nameless)
    }
    // So that nobody has to look into the masks to know this.
    const isUnknown = (item: Item) => item.type === "unknown"
    if (masks.some(({ items }) => items.some(isUnknown)))
      other.push({ type: "unknown", what: "mask" })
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
  private data(): Uint8Array {
    const length = this.short()
    this.skip(length)
    return this.bytes.subarray(this.at - length, this.at)
  }
  private text(): string {
    const bytes = this.data()
    if (bytes.length > maxText) throw malformed("a long text")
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

  /** What there is to draw on, which the list says only at its end. */
  private paper(isPage: boolean) {
    const { bytes, view } = this
    for (let at = 16; at + 5 <= bytes.length;) {
      const length = view.getUint32(at + 1, true)
      const isMeta = view.getUint8(at) === tags.meta && length >= 24
      if (isMeta && at + 29 <= bytes.length) {
        const start = at + (isPage ? 21 : 5)
        const [width, height] = [start, start + 4].map((at) =>
          view.getInt32(at, true)
        ) as [number, number]
        const budget = new Budget(width, height)
        // Operators count from the lower left corner of a page.
        return { budget, corner: isPage ? { x: 0, y: height } : null }
      }
      at += 5 + length
    }
    throw malformed("no size")
  }
  /** Text of any length up to the end of the record. */
  private rest(): Uint8Array {
    const start = this.at
    this.at = this.end
    return this.bytes.subarray(start, this.end)
  }

  /** The start of a saved box. */
  private form(items: Item[], drawing: Drawing, budget: Budget): OpenForm {
    const use = this.byte()
    const [x, y, placedWidth, placedHeight] = [
      this.int(),
      this.int(),
      this.int(),
      this.int(),
    ]
    const [width, height, margin] = [this.int(), this.int(), this.int()]
    const attributes = this.data()
    if (use > 1 || width < 0 || height < 0 || margin < 0)
      throw malformed("form")
    const isMask = use === 1
    drawing.other(false)
    const inner: Item[] = isMask ? [] : items
    const unknown = (what: string) => inner.push({ type: "unknown", what })
    // As LuaTeX does it. It leaves a side as it is if the box has none.
    const scale = (placed: number, own: number) => (own > 0 ? placed / own : 1)
    const matrix = [
      scale(placedWidth, width),
      0,
      0,
      scale(placedHeight, height),
      x,
      y,
    ] as const
    let group = -1
    let isOpenGroup = isMask
    try {
      const kind = groupOf(readDictionary(attributes))
      const isOne = kind !== "none"
      isOpenGroup ||= kind === "open"
      if (isMask && !isOne) unknown("a mask without a group")
      else if (isOne && !isMask) group = 0
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error
      unknown(error.message)
    }
    const box = reachOf({ width, height, margin })
    const corners = cornersOf(box)
    const form = drawing.inner(
      inner,
      height,
      corners,
      isMask ? identity : matrix,
      isMask ? "mask" : group === 0 ? "group" : "plain"
    )
    budget.take(4)
    if (!isMask) {
      inner.push(
        { type: "save" },
        { type: "transform", matrix },
        clipTo(corners)
      )
      if (group === 0) {
        group = inner.length
        inner.push({ type: "group", ...box, blends: false })
      }
    }
    return {
      around: { items, drawing },
      items: inner,
      drawing: form,
      group,
      mask: isMask ? { width, height, margin, items: inner } : null,
      isOpenGroup,
    }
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

  private glyphs(used: Set<number>): Extract<Item, { type: "glyphs" }> {
    const font = this.uint()
    const [baseline, expansion, count] = [this.int(), this.int(), this.uint()]
    if (count * glyphSize * 4 !== this.end - this.at) throw malformed("glyphs")
    const glyphs = new Int32Array(count * glyphSize)
    // Not a view of the bytes, because those need not be aligned.
    for (let i = 0; i < glyphs.length; i++, this.at += 4) {
      glyphs[i] = this.view.getInt32(this.at, true)
    }
    used.add(font)
    return { type: "glyphs", font, baseline, expansion, glyphs }
  }
}

const { moveTo, lineTo, close } = pathSteps
/** A clip with these corners, x and y in turn. */
const clipTo = (corners: readonly number[]) =>
  ({
    type: "path",
    path: Float64Array.of(
      ...corners.flatMap((value, i) =>
        i % 2 > 0 ? value : [i > 0 ? lineTo : moveTo, value]
      ),
      close
    ),
    fill: null,
    stroke: false,
    clip: "nonzero",
  }) as const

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

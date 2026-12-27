import {
  black,
  type DisplayList,
  firstGlyph,
  fontKey,
  glyphOf,
  glyphSize,
  identity,
  type Item,
  type ListFont,
  type Matrix,
  multiply,
  readColor,
  type Rgb,
  spPerPoint,
  transformed,
} from "@unitex/compiler-api/display-list"

import type { PlacedLine } from "./drawn-lines.ts"
import type { Picture } from "./images.ts"

/** Thinner lines than this are strokes in a PDF, and a stroke never vanishes. */
const thin = spPerPoint
/** Browsers draw larger letters as shapes, however we ask. In pixels. */
const maxFontSize = 2000

export interface PaintSources {
  /** The name of a loaded font by its key, and how many glyphs it has. */
  font(key: string): { family: string; glyphs: number } | undefined
  /** An image that is ready to be drawn. */
  image(index: number): Picture | undefined
}

/**
 * Draws display lists on a canvas. Every glyph has its own place, so the browser
 * does no layout: it only draws the shapes of the fonts, as sharp as its own
 * text.
 */
export class Painter {
  private readonly context: CanvasRenderingContext2D
  /** From scaled points to pixels. */
  private readonly base: Matrix
  private readonly list: DisplayList
  private readonly sources: PaintSources
  private readonly colors = new Map<number, Rgb[]>()
  private color = black
  /** Where the present items start. */
  private start = identity
  private matrix = identity
  private saved: { matrix: Matrix; color: Rgb }[] = []

  constructor(
    context: CanvasRenderingContext2D,
    base: Matrix,
    list: DisplayList,
    sources: PaintSources
  ) {
    this.context = context
    this.base = base
    this.list = list
    this.sources = sources
    // Shapes as they are, and not fitted to the pixels.
    context.textRendering = "geometricPrecision"
    context.fontKerning = "none"
    context.imageSmoothingQuality = "high"
  }

  /** Draws what is in no line. */
  other(): void {
    this.items(this.list.other)
  }

  line({ line, dx, dy }: PlacedLine): void {
    const { start, matrix, saved, color } = this
    this.saved = []
    this.matrix = this.start = [1, 0, 0, 1, dx, dy]
    this.items(line.items)
    // What a line leaves open ends with it.
    this.start = start
    this.matrix = matrix
    this.saved = saved
    this.setColor(color)
  }

  private items(items: readonly Item[]): void {
    this.setColor(this.color)
    for (const item of items) this.item(item)
  }

  private item(item: Item): void {
    switch (item.type) {
      case "glyphs":
        return this.glyphs(item)
      case "rule":
        return this.rule(item)
      case "image": {
        const picture = this.sources.image(item.index)
        if (!picture) return
        const { image, part } = picture
        const [a, b, c, d, e, f] = multiply(this.base, this.matrix)
        const width = item.width * part.width
        const height = item.height * part.height
        // Much larger than in the file, its pixels show, as in a PDF.
        const enlarged = Math.max(
          (Math.hypot(a, b) * width) / image.width,
          (Math.hypot(c, d) * height) / image.height
        )
        const { context } = this
        context.imageSmoothingEnabled =
          enlarged <= (96 / 72) * window.devicePixelRatio
        context.setTransform(a, b, c, d, e, f)
        const x = item.x + item.width * part.x
        const y = item.y + item.height * part.y
        return context.drawImage(image, x, y, width, height)
      }
      case "color":
        return this.setColor(this.colorAfter(item))
      case "save":
        this.saved.push({ matrix: this.matrix, color: this.color })
        return
      case "restore": {
        const before = this.saved.pop()
        this.matrix = before?.matrix ?? this.start
        return this.setColor(before?.color ?? this.color)
      }
      case "matrix":
        this.matrix = transformed(this.matrix, item)
        return
      // Pages with these come from the PDF.
      case "unknown":
    }
  }

  private setColor(color: Rgb): void {
    this.color = color
    this.context.fillStyle = `rgb(${color.join(" ")})`
  }

  private colorAfter({
    stack: number,
    command,
    data,
  }: Extract<Item, { type: "color" }>): Rgb {
    let stack = this.colors.get(number)
    if (!stack) this.colors.set(number, (stack = []))
    const color = readColor(data) ?? this.color
    if (command === "set") stack.splice(-1, 1, color)
    else if (command === "push") stack.push(color)
    else if (command === "pop") stack.pop()
    return stack.at(-1) ?? black
  }

  private rule({ x, y, width, height }: Extract<Item, { type: "rule" }>): void {
    // TeX leaves these out of the PDF. They only hold a line or a word apart.
    if (width === 0 || height === 0) return
    const [a, b, c, d, e, f] = multiply(this.base, this.matrix)
    this.context.setTransform(a, b, c, d, e, f)
    const atLeast = (size: number, scale: number) =>
      size <= thin ? Math.max(size, 1 / scale) : size
    const w = atLeast(width, Math.hypot(a, b))
    const h = atLeast(height, Math.hypot(c, d))
    this.context.fillRect(x - (w - width) / 2, y - (h - height) / 2, w, h)
  }

  private glyphs(item: Extract<Item, { type: "glyphs" }>): void {
    const { context } = this
    const font = this.list.fonts.get(item.font)!
    const loaded = this.sources.font(fontKey(font))
    if (!loaded) return
    const { matrix, pixels } = this.glyphMatrix(font, item.expansion)
    context.font = `${pixels}px ${loaded.family}`
    const [a, b, c, d, e, f] = multiply(this.base, this.matrix)
    const { glyphs, baseline } = item
    for (let i = 0; i < glyphs.length; i += glyphSize) {
      const glyph = glyphOf(glyphs[i]!, glyphs[i + 1]!)
      // Glyph 0 is what a font shows for characters that it does not have.
      // For others that it lacks, the browser would take one from another font.
      if (glyph < 1 || glyph >= loaded.glyphs) continue
      const x = glyphs[i + 2]!
      context.setTransform(
        matrix[0],
        matrix[1],
        matrix[2],
        matrix[3],
        a * x + c * baseline + e,
        b * x + d * baseline + f
      )
      context.fillText(String.fromCodePoint(firstGlyph + glyph - 1), 0, 0)
    }
  }

  /** The font's size in pixels, and what else happens to its glyphs. */
  private glyphMatrix(font: ListFont, expansion: number) {
    const [a, b, c, d] = multiply(this.base, this.matrix)
    const pixels = Math.min(font.size * Math.hypot(c, d), maxFontSize) || 1
    const size = font.size / pixels
    const stretch =
      size * (1 + expansion / 1_000_000) * ((font.extend || 1000) / 1000)
    const height = size * ((font.squeeze || 1000) / 1000)
    const slant = height * (font.slant / 1000)
    const matrix = [
      a * stretch,
      b * stretch,
      c * height - a * slant,
      d * height - b * slant,
    ] as const
    return { matrix, pixels }
  }
}

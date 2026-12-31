import {
  apply,
  black,
  type Box,
  common,
  cornersOf,
  type DisplayList,
  firstGlyph,
  fontKey,
  type Form,
  glyphOf,
  glyphSize,
  identity,
  inverse,
  type Item,
  type ListFont,
  type Matrix,
  move,
  multiply,
  type Path,
  reachOf,
  readColors,
  type Rgb,
  type Shading,
  spPerPoint,
  type Style,
  transformed,
} from "@unitex/compiler-api/display-list"

import type { PlacedLine } from "./drawn-lines.ts"
import type { Picture } from "./images.ts"
import {
  gradientOf,
  isEmpty,
  outlineOf,
  pixelsAround,
  strokeOutline,
} from "./shapes.ts"

/** Thinner lines than this are strokes in a PDF, and a stroke never vanishes. */
const thin = spPerPoint
/** Browsers draw larger letters as shapes, however we ask. In pixels. */
const maxFontSize = 2000

/** What a PDF starts with. */
const plain: Style = {
  fill: black,
  stroke: black,
  fillAlpha: 1,
  strokeAlpha: 1,
  blend: "source-over",
  lineWidth: spPerPoint,
  lineCap: "butt",
  lineJoin: "miter",
  miterLimit: 10,
  dash: [],
  dashStart: 0,
}

export interface PaintSources {
  /** The name of a loaded font by its key, and how many glyphs it has. */
  font(key: string): { family: string; glyphs: number } | undefined
  /** An image that is ready to be drawn. */
  image(index: number): Picture | undefined
}

type Colors = Partial<Pick<Style, "fill" | "stroke">>

/** What `save` keeps. */
interface State {
  readonly matrix: Matrix
  readonly style: Style
  /** Around all that the clips leave, in pixels of the present canvas. */
  readonly clip: Box
  readonly mask: Mask | null
}
interface Mask {
  readonly form: Form
  /** From the form to pixels. */
  readonly place: Matrix
  readonly box: Box
  /** What it lets through, when something has needed it. */
  canvas?: HTMLCanvasElement | undefined
}
interface Layer {
  readonly context: CanvasRenderingContext2D
  readonly base: Matrix
  readonly state: State
  readonly saved: State[]
  /** Where the new canvas is on this one. */
  readonly box: Box
}

/**
 * Draws display lists on a canvas. Every glyph has its own place, so the browser
 * does no layout: it only draws the shapes of the fonts, as sharp as its own
 * text.
 */
export class Painter {
  private context: CanvasRenderingContext2D
  /** From scaled points to pixels. */
  private base: Matrix
  private readonly list: DisplayList
  private readonly sources: PaintSources
  private readonly colors = new Map<number, Colors[]>()
  /** Where the present items start. */
  private start = identity
  private state: State
  private saved: State[] = []
  /** The canvases under the present one. Null for a group without its own. */
  private readonly layers: (Layer | null)[] = []
  private readonly masks: Mask[] = []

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
    const { width, height } = context.canvas
    const clip = { left: 0, top: 0, right: width, bottom: height }
    this.state = { matrix: identity, style: plain, clip, mask: null }
    prepare(context)
  }

  /** Draws what is in no line. */
  other(): void {
    this.items(this.list.other)
  }

  line({ line, dx, dy }: PlacedLine): void {
    const { start, state, saved } = this
    this.saved = []
    this.start = move(dx, dy)
    this.state = { ...state, matrix: this.start }
    this.items(line.items)
    // What a line leaves open ends with it.
    this.start = start
    this.state = state
    this.saved = saved
  }

  private items(items: readonly Item[]): void {
    const { context } = this
    const depth = this.saved.length
    for (const item of items) this.item(item)
    for (let i = this.saved.length; i > depth; i--) context.restore()
    for (const mask of this.masks.splice(0)) free(mask)
  }

  private item(item: Item): void {
    const { state } = this
    switch (item.type) {
      case "glyphs":
        return this.draw(() => this.glyphs(item))
      case "rule":
        return this.draw(() => this.rule(item))
      case "image":
        return this.draw(() => this.image(item))
      case "path":
        return this.path(item)
      case "shading":
        return this.draw(() => this.shading(item.shading))
      case "color":
        return this.setStyle(this.colorAfter(item))
      case "style":
        return this.setStyle(item.style)
      case "save":
        this.saved.push(state)
        return this.context.save()
      case "restore": {
        const before = this.saved.pop()
        if (before) this.context.restore()
        this.state = before ?? { ...state, matrix: this.start }
        return this.dropMask(state.mask)
      }
      case "matrix":
      case "transform":
        this.state = { ...state, matrix: transformed(state.matrix, item) }
        return
      case "mask": {
        const { form, x, y } = item
        this.state = { ...state, mask: form && this.maskOf(form, x, y) }
        return this.dropMask(state.mask)
      }
      case "group":
        return this.group(item)
      case "groupEnd":
        return this.groupEnd()
      // Pages with these come from the PDF.
      case "unknown":
    }
  }

  private setStyle(change: Partial<Style>): void {
    this.state = { ...this.state, style: { ...this.state.style, ...change } }
  }

  private colorAfter({
    stack: number,
    command,
    data,
  }: Extract<Item, { type: "color" }>): Colors {
    let stack = this.colors.get(number)
    if (!stack) this.colors.set(number, (stack = []))
    const colors = readColors(data) ?? {}
    if (command === "set") stack.splice(-1, 1, colors)
    else if (command === "push") stack.push(colors)
    else if (command === "pop") stack.pop()
    return stack.at(-1) ?? { fill: black, stroke: black }
  }

  /** From the present items to pixels. */
  private get place(): Matrix {
    return multiply(this.base, this.state.matrix)
  }

  /** One thing on the page, through the mask if there is one. */
  private draw(paint: () => void): void {
    const { mask, clip, style } = this.state
    if (!mask) return paint()
    const box = common(clip, mask.box)
    if (isEmpty(box)) return
    this.open(box, { ...style, blend: "source-over" })
    paint()
    this.close({ ...style, fillAlpha: 1 }, mask)
  }

  private group(item: Extract<Item, { type: "group" }>): void {
    const { style, clip, mask } = this.state
    const isPlain =
      style.fillAlpha === 1 && style.blend === "source-over" && !mask
    if (isPlain && !item.blends) {
      this.layers.push(null)
      this.setStyle({ strokeAlpha: 1 })
      return
    }
    const box = common(clip, pixelsAround(this.place, cornersOf(item)))
    this.open(isEmpty(box) ? { left: 0, top: 0, right: 1, bottom: 1 } : box, {
      ...style,
      fillAlpha: 1,
      strokeAlpha: 1,
      blend: "source-over",
    })
  }
  private groupEnd(): void {
    const layer = this.layers.at(-1)
    if (layer) this.close(layer.state.style, layer.state.mask)
    else this.layers.pop()
  }

  /** Draws on a canvas of its own from now on, which covers this box. */
  private open(box: Box, style: Style): void {
    const { context, base, state, saved } = this
    this.layers.push({ context, base, state, saved, box })
    const [width, height] = [box.right - box.left, box.bottom - box.top]
    this.context = contextOf(width, height)
    this.base = multiply(move(-box.left, -box.top), base)
    this.saved = []
    this.state = {
      matrix: state.matrix,
      style,
      clip: { left: 0, top: 0, right: width, bottom: height },
      mask: null,
    }
  }

  /** Puts that canvas onto the one before it. */
  private close(style: Style, mask: Mask | null): void {
    const { box, ...before } = this.layers.pop()!
    const { context: drawn, state } = this
    Object.assign(this, before)
    this.dropMask(state.mask)
    if (mask) {
      drawn.setTransform(1, 0, 0, 1, 0, 0)
      drawn.globalAlpha = 1
      drawn.globalCompositeOperation = "destination-in"
      const [x, y] = [mask.box.left - box.left, mask.box.top - box.top]
      drawn.drawImage(this.canvasOf(mask), x, y)
    }
    const { context } = this
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.globalAlpha = style.fillAlpha
    context.globalCompositeOperation = style.blend
    context.drawImage(drawn.canvas, box.left, box.top)
    drawn.canvas.width = 0
  }

  private maskOf(form: Form, x: number, y: number): Mask {
    const place = multiply(this.place, move(x, y))
    const { width, height } = this.context.canvas
    const canvas = { left: 0, top: 0, right: width, bottom: height }
    const box = common(canvas, pixelsAround(place, cornersOf(reachOf(form))))
    const mask = { form, place, box }
    this.masks.push(mask)
    return mask
  }

  /** Gives the memory back, unless `restore` brings the mask back. */
  private dropMask(mask: Mask | null): void {
    if (mask && mask !== this.state.mask && mask !== this.saved.at(-1)?.mask)
      free(mask)
  }

  /** The form in light and dark, as that much of what is drawn through it. */
  private canvasOf(mask: Mask): HTMLCanvasElement {
    if (mask.canvas) return mask.canvas
    const { form, box } = mask
    const [width, height] = [box.right - box.left, box.bottom - box.top]
    const context = contextOf(width, height, { willReadFrequently: true })
    context.fillStyle = "black"
    context.fillRect(0, 0, width, height)
    const place = multiply(move(-box.left, -box.top), mask.place)
    context.setTransform(...(place as [...Matrix]))
    const clip = new Path2D()
    const { x, y, width: w, height: h } = reachOf(form)
    clip.rect(x, y, w, h)
    context.clip(clip)
    const list = { ...this.list, other: form.items }
    new Painter(context, place, list, this.sources).other()
    const pixels = context.getImageData(0, 0, width, height)
    const { data } = pixels
    for (let i = 0; i < data.length; i += 4) {
      const [red, green, blue] = [data[i]!, data[i + 1]!, data[i + 2]!]
      data[i + 3] = 0.3 * red + 0.59 * green + 0.11 * blue
    }
    context.putImageData(pixels, 0, 0)
    return (mask.canvas = context.canvas)
  }

  private fillWith({ fill, fillAlpha, blend }: Style): void {
    const { context } = this
    context.fillStyle = colorOf(fill)
    context.globalAlpha = fillAlpha
    context.globalCompositeOperation = blend
  }
  private strokeWith({ stroke, strokeAlpha, blend }: Style): void {
    const { context } = this
    context.strokeStyle = colorOf(stroke)
    context.globalAlpha = strokeAlpha
    context.globalCompositeOperation = blend
  }

  private path({ path, fill, stroke, clip }: Path): void {
    const { outline, places } = outlineOf(path)
    if (fill || stroke) {
      this.draw(() => {
        const { context, place } = this
        const { style } = this.state
        if (fill) {
          this.fillWith(style)
          context.setTransform(...(place as [...Matrix]))
          context.fill(outline, fill)
        }
        if (stroke) {
          this.strokeWith(style)
          strokeOutline(context, place, outline, style)
        }
      })
    }
    if (!clip) return
    const { context, place, state } = this
    context.setTransform(...(place as [...Matrix]))
    context.clip(outline, clip)
    const box = common(state.clip, pixelsAround(place, places))
    this.state = { ...state, clip: box }
  }

  private shading(shading: Shading): void {
    const { context, place } = this
    const { clip, style } = this.state
    const back = inverse(place)
    if (!back || isEmpty(clip)) return
    // Everything that the clips leave, from pixels to where the shading is.
    const { left, top, right, bottom } = clip
    const corners = [left, top, right, top, right, bottom, left, bottom]
    this.fillWith(style)
    context.setTransform(...(place as [...Matrix]))
    context.fillStyle = gradientOf(context, shading)
    context.beginPath()
    for (let i = 0; i < corners.length; i += 2) {
      context.lineTo(...apply(back, corners[i]!, corners[i + 1]!))
    }
    context.fill()
  }

  private image(item: Extract<Item, { type: "image" }>): void {
    const picture = this.sources.image(item.index)
    if (!picture) return
    const { image, part } = picture
    const { context, place } = this
    const width = item.width * part.width
    const height = item.height * part.height
    // Much larger than in the file, its pixels show, as in a PDF.
    const enlarged = Math.max(
      (Math.hypot(place[0], place[1]) * width) / image.width,
      (Math.hypot(place[2], place[3]) * height) / image.height
    )
    this.fillWith(this.state.style)
    context.imageSmoothingEnabled =
      enlarged <= (96 / 72) * window.devicePixelRatio
    context.setTransform(...(place as [...Matrix]))
    const x = item.x + item.width * part.x
    const y = item.y + item.height * part.y
    context.drawImage(image, x, y, width, height)
  }

  private rule({ x, y, width, height }: Extract<Item, { type: "rule" }>): void {
    // TeX leaves these out of the PDF. They only hold a line or a word apart.
    if (width === 0 || height === 0) return
    const { context, place } = this
    const [a, b, c, d] = place
    const { style } = this.state
    this.fillWith(style)
    if (width <= thin || height <= thin) {
      context.fillStyle = colorOf(style.stroke)
      context.globalAlpha = style.strokeAlpha
    }
    context.setTransform(...(place as [...Matrix]))
    const atLeast = (size: number, scale: number) =>
      size <= thin ? Math.max(size, 1 / scale) : size
    const w = atLeast(width, Math.hypot(a, b))
    const h = atLeast(height, Math.hypot(c, d))
    context.fillRect(x - (w - width) / 2, y - (h - height) / 2, w, h)
  }

  private glyphs(item: Extract<Item, { type: "glyphs" }>): void {
    const { context } = this
    const font = this.list.fonts.get(item.font)!
    const loaded = this.sources.font(fontKey(font))
    if (!loaded) return
    const { matrix, pixels } = this.glyphMatrix(font, item.expansion)
    this.fillWith(this.state.style)
    context.font = `${pixels}px ${loaded.family}`
    const [a, b, c, d, e, f] = this.place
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
    const [a, b, c, d] = this.place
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

/** At once, and not when the browser gets to it. It is made again if needed. */
function free(mask: Mask): void {
  if (mask.canvas) mask.canvas.width = 0
  mask.canvas = undefined
}

const colorOf = (color: Rgb) => `rgb(${color.join(" ")})`

function contextOf(
  width: number,
  height: number,
  settings?: CanvasRenderingContext2DSettings
): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", settings)!
  prepare(context)
  return context
}

/** Shapes as they are, and not fitted to the pixels. */
function prepare(context: CanvasRenderingContext2D): void {
  context.textRendering = "geometricPrecision"
  context.fontKerning = "none"
  context.imageSmoothingQuality = "high"
}

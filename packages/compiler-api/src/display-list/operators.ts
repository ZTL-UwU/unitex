import { toRgb } from "./colors.ts"
import {
  type Form,
  type Item,
  type Path,
  pathSteps,
  spPerPoint,
} from "./format.ts"
import {
  identity,
  type Matrix,
  move,
  multiply,
  transformed,
} from "./geometry.ts"
import {
  maxNumber,
  numbersOf,
  PdfName,
  PdfTokens,
  type PdfValue,
  PdfWord,
  readDictionary,
  Unsupported,
} from "./pdf-values.ts"
import {
  caps,
  type GraphicsState,
  joins,
  readGraphicsState,
  readShading,
  type Shading,
  type Style,
} from "./resources.ts"

/** How LuaTeX moves before it writes operators. */
export const modes = {
  position: 0,
  page: 1,
  always: 2,
  raw: 3,
  text: 4,
} as const

interface Point {
  readonly x: number
  readonly y: number
}

/**
 * What all the drawings of a list have at most together. A plot with 50,000
 * points stays below, and `docs/spikes/N5-drawings.md` says how long the largest
 * ones take. A page with more comes from the PDF.
 */
export class Budget {
  private items = 100_000
  private numbers = 400_000

  take(items: number, numbers: number): void {
    this.items -= items
    this.numbers -= numbers
    if (this.items < 0 || this.numbers < 0) {
      throw new TypeError("Malformed list: too much to draw")
    }
  }
}

/** What a picture of its own costs, as so many items. */
const layerCost = 1000

interface Saved {
  matrix: Matrix
  place: Point | null
  isMasked: boolean
}
interface Resource {
  text: Uint8Array
  state?: GraphicsState
  shading?: Shading
  /** The form of a soft mask. */
  form?: Form
}

const { moveTo, lineTo, curveTo, close } = pathSteps

/**
 * Follows what LuaTeX and a viewer of PDFs do with the operators of a page, a
 * line or a form, and turns them into items. An operator that it does not know
 * becomes an item of the type `unknown`, so that the page comes from the PDF.
 */
export class Drawing {
  private readonly items: Item[]
  private readonly budget: Budget
  /** The lower left corner of the page or form. A paragraph does not know it. */
  private readonly corner: Point | null
  /** Where LuaTeX believes that the operators' own 0, 0 is. */
  private place: Point | null
  private matrix: Matrix
  private saved: Saved[] = []
  private isMasked = false
  private readonly resources = new Map<string, Resource>()
  private last: Resource | null = null
  private path: number[] = []
  private at: Point = { x: 0, y: 0 }
  private start: Point = { x: 0, y: 0 }
  private clip: Path["fill"] = null
  /** Something is different now from how it was at the start. */
  private hasChanged = false
  /** It mixes colours with those below it. */
  blends = false
  hasOperators = false

  constructor(
    items: Item[],
    budget: Budget,
    corner: Point | null,
    matrix: Matrix = identity
  ) {
    this.items = items
    this.budget = budget
    this.corner = this.place = corner
    this.matrix = matrix
  }

  /** Whether it has begun an outline and not drawn it. */
  get hasPath(): boolean {
    return this.path.length > 0
  }
  /** Whether it has not put back what it saved, or not drawn what it began. */
  get isOpen(): boolean {
    return this.saved.length > 0 || this.hasPath
  }
  /** Whether what is drawn next looks different because of this. */
  get isFelt(): boolean {
    return this.isOpen || (this.hasOperators && this.hasChanged)
  }
  private get origin(): Point {
    if (!this.place) throw new Unsupported("an unknown place")
    return this.place
  }

  /** Through a mask, each thing is a picture of its own first. */
  private countLayer(isLayer = this.isMasked): void {
    if (isLayer) this.budget.take(layerCost, 0)
  }

  /**
   * For a saved box of this height, whose own 0, 0 is its top left corner. Null
   * if it is a mask, which gets its place later.
   */
  inner(
    items: Item[],
    height: number,
    matrix: Matrix | null,
    isGroup: boolean
  ): Drawing {
    const place = multiply(this.matrix, matrix ?? identity)
    const corner = { x: 0, y: height }
    const inner = new Drawing(items, this.budget, corner, place)
    inner.isMasked = matrix !== null && !isGroup && this.isMasked
    this.countLayer(matrix === null || isGroup)
    if (!inner.isSane()) this.unknown("the place of a form")
    return inner
  }

  /** Text and other things of TeX come next. */
  other(isText: boolean): void {
    if (this.path.length > 0) this.unknown("a path around something else")
    this.path = []
    this.countLayer()
    // LuaTeX starts text at the corner of the page.
    if (isText) this.place = this.corner
  }

  private keep(): void {
    const { matrix, place, isMasked } = this
    this.saved.push({ matrix, place, isMasked })
  }

  /** TeX's own `\pdfsave`. */
  save({ x, y }: Point): void {
    this.place = { x, y }
    this.keep()
  }
  restore({ x, y }: Point): void {
    this.place = { x, y }
    const saved = this.saved.pop()
    this.matrix = saved?.matrix ?? identity
    this.isMasked = saved?.isMasked ?? false
  }
  /** TeX's own `\pdfsetmatrix`. False if it is out of range. */
  transform(item: Extract<Item, { type: "matrix" }>): boolean {
    this.place = { x: item.x, y: item.y }
    this.matrix = transformed(this.matrix, item)
    if (this.saved.length === 0) this.hasChanged = true
    return this.isSane()
  }
  private isSane(): boolean {
    const isSane = this.matrix.every(
      (value, i) => Math.abs(value) <= (i < 4 ? maxNumber : 1e15)
    )
    if (!isSane) this.matrix = identity
    return isSane
  }

  /** What a name in the operators stands for. */
  resource(kind: string, name: string, text: Uint8Array): void {
    this.last = { text }
    this.resources.set(`${kind}/${name}`, this.last)
  }
  /** The form of the soft mask that came last. */
  maskForm(form: Form): void {
    if (this.last) this.last.form = form
  }

  operators(mode: number, position: Point, data: Uint8Array): void {
    if (mode === modes.position) this.place = position
    else if (mode === modes.text) this.place = this.corner
    this.hasOperators = true
    const tokens = new PdfTokens(data)
    let values: PdfValue[] = []
    try {
      for (;;) {
        const token = tokens.next()
        if (token === undefined) break
        if (token instanceof PdfWord) {
          this.operator(token.word, values)
          if (values.length > 0) values = []
        } else {
          values.push(token)
          if (values.length > 100) throw new Unsupported("many values")
        }
      }
      if (values.length > 0) throw new Unsupported("values without an operator")
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error
      this.unknown(error.message)
    }
  }

  private unknown(what: string): void {
    this.items.push({ type: "unknown", what })
  }
  private emit(item: Item, numbers = 0): void {
    this.budget.take(1, numbers)
    this.items.push(item)
  }
  private style(change: Partial<Style>): void {
    if (this.saved.length === 0) this.hasChanged = true
    if (change.blend) this.blends = true
    this.emit({ type: "style", style: change })
  }

  private operator(word: string, values: PdfValue[]): void {
    switch (word) {
      case "m":
        return this.step(moveTo, values, 2)
      case "l":
        return this.step(lineTo, values, 2)
      case "c":
        return this.step(curveTo, values, 6)
      case "v":
      case "y":
        return this.shortCurve(word, values)
      case "h":
        this.numbers(values, 0)
        if (this.path.length === 0) throw new Unsupported("h")
        this.path.push(close)
        this.at = this.start
        return
      case "re":
        return this.rectangle(values)
      case "W":
      case "W*":
        this.numbers(values, 0)
        this.clip = word === "W" ? "nonzero" : "evenodd"
        return
      case "n":
      case "S":
      case "s":
      case "f":
      case "F":
      case "f*":
      case "B":
      case "B*":
      case "b":
      case "b*":
        this.numbers(values, 0)
        return this.paint(word)
      default:
    }
    // PDF allows nothing else between a path and what draws it.
    if (this.path.length > 0) throw new Unsupported(`${word} in a path`)
    switch (word) {
      case "q":
        this.numbers(values, 0)
        this.keep()
        return this.emit({ type: "save" })
      case "Q": {
        this.numbers(values, 0)
        const saved = this.saved.pop()
        if (!saved) throw new Unsupported("Q without a q")
        this.matrix = saved.matrix
        this.isMasked = saved.isMasked
        this.emit({ type: "restore" })
        const { place } = saved
        if (place?.x === this.place?.x && place?.y === this.place?.y) return
        // LuaTeX does not know that this took it back to another place.
        if (!place) throw new Unsupported("an unknown place")
        const { x, y } = this.origin
        return this.change(move(place.x - x, place.y - y))
      }
      case "cm": {
        const [a, b, c, d, e, f] = this.numbers(values, 6) as [...Matrix]
        const { x, y } = this.origin
        // Around the origin, with y downward.
        return this.change([
          a,
          -b,
          -c,
          d,
          x + e * spPerPoint - a * x + c * y,
          y - f * spPerPoint + b * x - d * y,
        ])
      }
      case "w":
        return this.style({ lineWidth: this.size(values) * spPerPoint })
      case "J":
        return this.style({ lineCap: this.choice(values, caps) })
      case "j":
        return this.style({ lineJoin: this.choice(values, joins) })
      case "M": {
        const [miterLimit] = this.numbers(values, 1) as [number]
        if (miterLimit < 1) throw new Unsupported("M")
        return this.style({ miterLimit })
      }
      case "d":
        return this.dash(values)
      case "g":
      case "rg":
      case "k":
        return this.style({ fill: this.color(word, values) })
      case "G":
      case "RG":
      case "K":
        return this.style({ stroke: this.color(word.toLowerCase(), values) })
      case "gs":
        return this.graphicsState(this.find("ExtGState", values))
      case "sh":
        return this.shading(this.find("Shading", values))
      // Notes for programs that read a page to somebody. Layers are notes too,
      // but somebody can hide them.
      case "BMC":
      case "BDC":
      case "MP":
      case "DP": {
        const [tag] = values
        if (!(tag instanceof PdfName) || tag.name === "OC")
          throw new Unsupported(word)
        return
      }
      case "EMC":
        return
      default:
        throw new Unsupported(word)
    }
  }

  private numbers(values: PdfValue[], count: number): number[] {
    if (values.length !== count) throw new Unsupported("values")
    for (const value of values)
      if (typeof value !== "number") throw new Unsupported("values")
    return values as number[]
  }
  private size(values: PdfValue[]): number {
    const [size] = this.numbers(values, 1) as [number]
    if (size < 0) throw new Unsupported("size")
    return size
  }
  private choice<T>(values: PdfValue[], choices: readonly T[]): T {
    const choice = choices[this.numbers(values, 1)[0]!]
    if (choice === undefined) throw new Unsupported("choice")
    return choice
  }
  private color(word: string, values: PdfValue[]) {
    const count = { g: 1, rg: 3, k: 4 }[word]!
    return toRgb(this.numbers(values, count))
  }
  private dash(values: PdfValue[]): void {
    const [lengths, start] = values
    if (values.length !== 2 || !Array.isArray(lengths) || lengths.length > 100)
      throw new Unsupported("d")
    const dash = numbersOf(lengths, lengths.length)
    const isRight =
      dash.every((length) => length >= 0) &&
      (dash.length === 0 || dash.some((length) => length > 0)) &&
      typeof start === "number" &&
      start >= 0
    if (!isRight) throw new Unsupported("d")
    this.style({
      dash: dash.map((length) => length * spPerPoint),
      dashStart: start * spPerPoint,
    })
  }

  private change(matrix: Matrix): void {
    this.matrix = multiply(this.matrix, matrix)
    if (this.saved.length === 0) this.hasChanged = true
    if (!this.isSane()) throw new Unsupported("cm")
    this.emit({ type: "transform", matrix })
  }

  private step(kind: number, values: PdfValue[], count: number): void {
    this.numbers(values, count)
    if (this.path.length === 0 && kind !== moveTo) throw new Unsupported("path")
    this.budget.take(0, count + 1)
    this.path.push(kind)
    const { x, y } = this.origin
    for (let i = 0; i < count; i += 2) {
      this.path.push(
        x + (values[i] as number) * spPerPoint,
        y - (values[i + 1] as number) * spPerPoint
      )
    }
    this.at = {
      x: values[count - 2] as number,
      y: values[count - 1] as number,
    }
    if (kind === moveTo) this.start = this.at
  }
  /** The first or the last handle is at the end of the curve. */
  private shortCurve(word: "v" | "y", values: PdfValue[]): void {
    const [a, b, c, d] = this.numbers(values, 4) as [
      number,
      number,
      number,
      number,
    ]
    const { x, y } = this.at
    const all = word === "v" ? [x, y, a, b, c, d] : [a, b, c, d, c, d]
    this.step(curveTo, all, 6)
  }
  private rectangle(values: PdfValue[]): void {
    const [x, y, width, height] = this.numbers(values, 4) as [
      number,
      number,
      number,
      number,
    ]
    this.step(moveTo, [x, y], 2)
    this.step(lineTo, [x + width, y], 2)
    this.step(lineTo, [x + width, y + height], 2)
    this.step(lineTo, [x, y + height], 2)
    this.path.push(close)
    this.at = this.start
  }

  private paint(word: string): void {
    const { path, clip } = this
    this.path = []
    this.clip = null
    if (path.length === 0) {
      if (clip) throw new Unsupported("W without a path")
      return
    }
    const letter = word[0]!
    if (letter === "s" || letter === "b") path.push(close)
    const isFilled = "fFBb".includes(letter)
    const rule = word.endsWith("*") ? "evenodd" : "nonzero"
    const fill = isFilled ? rule : null
    const stroke = "SsBb".includes(letter)
    if (!clip && !fill && !stroke) return
    if (clip && this.saved.length === 0) this.hasChanged = true
    if (fill || stroke) this.countLayer()
    this.emit({
      type: "path",
      path: Float64Array.from(path),
      fill,
      stroke,
      clip,
    })
  }

  private find(kind: string, values: PdfValue[]): Resource {
    const [name] = values
    const found =
      values.length === 1 && name instanceof PdfName
        ? this.resources.get(`${kind}/${name.name}`)
        : undefined
    if (!found) throw new Unsupported(`an unknown name in /${kind}`)
    return found
  }
  private graphicsState(resource: Resource): void {
    resource.state ??= readGraphicsState(readDictionary(resource.text))
    const { style, mask } = resource.state
    if (Object.keys(style).length > 0) this.style(style)
    if (!mask) return
    const { form } = resource
    if (mask === "form" && !form) throw new Unsupported("/SMask")
    if (this.saved.length === 0) this.hasChanged = true
    const { x, y } = this.origin
    this.isMasked = mask === "form"
    this.emit({
      type: "mask",
      form: mask === "form" ? form! : null,
      x,
      y: y - (form?.height ?? 0),
    })
  }
  private shading(resource: Resource): void {
    resource.shading ??= readShading(readDictionary(resource.text))
    const { from, to, extend, stops } = resource.shading
    const { x, y } = this.origin
    const placed = ([left, up, ...radius]: readonly number[]) => [
      x + left! * spPerPoint,
      y - up! * spPerPoint,
      ...radius.map((value) => value * spPerPoint),
    ]
    this.countLayer()
    this.emit({
      type: "shading",
      shading: { from: placed(from), to: placed(to), extend, stops },
    })
  }
}

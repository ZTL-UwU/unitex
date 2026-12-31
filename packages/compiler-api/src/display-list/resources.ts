import { type Rgb, toRgb } from "./colors.ts"
import {
  numbersOf,
  type PdfDictionary,
  PdfName,
  type PdfValue,
  Unsupported,
} from "./pdf-values.ts"

/**
 * How lines and areas are drawn. Lengths are in scaled points. An item of the
 * type `style` has those that change.
 */
export interface Style {
  readonly fill: Rgb
  readonly stroke: Rgb
  /** From 0, which cannot be seen, to 1. */
  readonly fillAlpha: number
  readonly strokeAlpha: number
  readonly blend: Blend
  readonly lineWidth: number
  readonly lineCap: "butt" | "round" | "square"
  readonly lineJoin: "miter" | "round" | "bevel"
  readonly miterLimit: number
  readonly dash: readonly number[]
  readonly dashStart: number
}

export const caps = ["butt", "round", "square"] as const
export const joins = ["miter", "round", "bevel"] as const

/** PDF's names, and those of a canvas for the same. */
const blends = {
  Normal: "source-over",
  Multiply: "multiply",
  Screen: "screen",
  Overlay: "overlay",
  Darken: "darken",
  Lighten: "lighten",
  ColorDodge: "color-dodge",
  ColorBurn: "color-burn",
  HardLight: "hard-light",
  SoftLight: "soft-light",
  Difference: "difference",
  Exclusion: "exclusion",
  Hue: "hue",
  Saturation: "saturation",
  Color: "color",
  Luminosity: "luminosity",
} as const
export type Blend = (typeof blends)[keyof typeof blends]

/** A change of colour along a line, or from one circle to another. */
export interface Shading {
  /** x, y and, for circles, radius of the start and of the end. */
  readonly from: readonly number[]
  readonly to: readonly number[]
  /** Whether the first and the last colour go on beyond. */
  readonly extend: readonly [boolean, boolean]
  readonly stops: readonly { readonly at: number; readonly color: Rgb }[]
}

export interface GraphicsState {
  readonly style: Partial<Style>
  /** `form`: the soft mask is the form that belongs to this resource. */
  readonly mask: "form" | "none" | undefined
}

const only = (dictionary: PdfDictionary, allowed: readonly string[]) => {
  for (const key of dictionary.keys())
    if (!allowed.includes(key)) throw new Unsupported(`/${key}`)
}
const isName = (value: PdfValue | undefined, name: string) =>
  value instanceof PdfName && value.name === name

function alpha(value: PdfValue): number {
  if (typeof value !== "number" || value < 0 || value > 1)
    throw new Unsupported("alpha")
  return value
}

/** What `/name gs` sets. */
export function readGraphicsState(dictionary: PdfDictionary): GraphicsState {
  const style: { -readonly [K in keyof Style]?: Style[K] } = {}
  let mask: GraphicsState["mask"]
  for (const [key, value] of dictionary) {
    switch (key) {
      case "ca":
        style.fillAlpha = alpha(value)
        break
      case "CA":
        style.strokeAlpha = alpha(value)
        break
      case "BM": {
        const name = value instanceof PdfName ? value.name : ""
        if (!Object.hasOwn(blends, name)) throw new Unsupported("/BM")
        style.blend = blends[name as keyof typeof blends]
        break
      }
      case "SMask":
        mask = isName(value, "None") ? "none" : readMask(value)
        break
      case "AIS":
        if (value !== false) throw new Unsupported("/AIS")
        break
      // How a printer hits its pixels.
      case "Type":
      case "SA":
        break
      default:
        throw new Unsupported(`/${key}`)
    }
  }
  return { style, mask }
}

function readMask(value: PdfValue): "form" {
  if (!(value instanceof Map)) throw new Unsupported("/SMask")
  only(value, ["Type", "S", "G"])
  if (!isName(value.get("S"), "Luminosity")) throw new Unsupported("/SMask")
  return "form"
}

const components: Record<string, number> = {
  DeviceGray: 1,
  DeviceRGB: 3,
  DeviceCMYK: 4,
}
/** How many numbers a colour has, or undefined in a space that we do not know. */
const countOf = (space: PdfValue | undefined) =>
  space instanceof PdfName && Object.hasOwn(components, space.name)
    ? components[space.name]
    : undefined
/** What a table of colours for a gradient has at most. */
const maxStops = 512

/** What `/name sh` draws, in the unit of the operators. */
export function readShading(dictionary: PdfDictionary): Shading {
  only(dictionary, [
    "ShadingType",
    "ColorSpace",
    "Domain",
    "Coords",
    "Function",
    "Extend",
  ])
  const type = dictionary.get("ShadingType")
  const space = dictionary.get("ColorSpace")
  const count = countOf(space)
  if ((type !== 2 && type !== 3) || !count) throw new Unsupported("shading")
  const place = numbersOf(dictionary.get("Coords"), type === 2 ? 4 : 6)
  if (type === 3)
    checkCircles(place as [number, number, number, number, number, number])
  const domain = dictionary.has("Domain")
    ? numbersOf(dictionary.get("Domain"), 2)
    : [0, 1]
  const extend = dictionary.get("Extend") ?? [false, false]
  if (
    !Array.isArray(extend) ||
    extend.length !== 2 ||
    !extend.every((value) => typeof value === "boolean")
  ) {
    throw new Unsupported("/Extend")
  }
  const [first, last] = domain as [number, number]
  if (!(first < last)) throw new Unsupported("/Domain")

  const stops: { at: number; color: Rgb }[] = []
  const add = (piece: Piece) => {
    // Between two colours of a screen a browser does what the PDF asks for.
    // Printers' colours and curves are not straight there.
    const isStraight = count !== 4 && piece.exponent === 1
    const steps = isStraight ? 1 : 32
    for (let i = 0; i <= steps; i++) {
      const at = piece.start + ((piece.end - piece.start) * i) / steps
      const part = piece.from + ((piece.to - piece.from) * i) / steps
      const values = piece.first.map(
        (value, k) => value + part ** piece.exponent * (piece.last[k]! - value)
      )
      stops.push({
        at: Math.min(1, Math.max(0, (at - first) / (last - first))),
        color: toRgb(values),
      })
    }
    if (stops.length > maxStops) throw new Unsupported("/Functions")
  }
  for (const piece of piecesOf(dictionary.get("Function"), first, last, count))
    add(piece)
  const half = place.length / 2
  return {
    from: place.slice(0, half),
    to: place.slice(half),
    extend: extend as [boolean, boolean],
    stops,
  }
}

/** Between circles that are not in each other, viewers draw different things. */
function checkCircles(
  place: [number, number, number, number, number, number]
): void {
  const [x1, y1, r1, x2, y2, r2] = place
  const isInside = Math.hypot(x2 - x1, y2 - y1) <= Math.abs(r2 - r1)
  if (r1 < 0 || r2 < 0 || !isInside) throw new Unsupported("/Coords")
}

/** A part of a function: first + t^exponent · (last - first). */
interface Piece {
  /** Where it is in the shading. */
  start: number
  end: number
  /** The values of t there. */
  from: number
  to: number
  first: readonly number[]
  last: readonly number[]
  exponent: number
}

/** Functions of one number: PDF's type 2, and several of them side by side. */
function piecesOf(
  value: PdfValue | undefined,
  start: number,
  end: number,
  count: number
): Piece[] {
  if (!(value instanceof Map)) throw new Unsupported("/Function")
  if (value.get("FunctionType") === 2) return [simple(value, start, end, count)]
  if (value.get("FunctionType") !== 3) throw new Unsupported("/Function")
  only(value, ["FunctionType", "Domain", "Functions", "Bounds", "Encode"])
  const parts = value.get("Functions")
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new Unsupported("/Functions")
  }
  const [low, high] = numbersOf(value.get("Domain"), 2) as [number, number]
  // Outside, the first and the last colour would go on.
  if (low !== start || high !== end) throw new Unsupported("/Domain")
  const bounds = numbersOf(value.get("Bounds"), parts.length - 1)
  const encode = numbersOf(value.get("Encode"), 2 * parts.length)
  const edges = [low, ...bounds, high]
  return parts.flatMap((part, i) => {
    const [from, to] = [edges[i]!, edges[i + 1]!]
    if (from > to || !(part instanceof Map)) throw new Unsupported("/Bounds")
    if (from === to) return []
    const [a, b] = [encode[2 * i]!, encode[2 * i + 1]!]
    const piece = simple(part, a, b, count)
    return [{ ...piece, start: from, end: to }]
  })
}

function simple(
  value: PdfDictionary,
  from: number,
  to: number,
  count: number
): Piece {
  only(value, ["FunctionType", "Domain", "C0", "C1", "N"])
  if (value.get("FunctionType") !== 2) throw new Unsupported("/Function")
  const [low, high] = numbersOf(value.get("Domain"), 2) as [number, number]
  const exponent = value.get("N")
  if (typeof exponent !== "number" || exponent <= 0 || exponent > 100)
    throw new Unsupported("/N")
  if (Math.min(from, to) < Math.max(low, 0) || Math.max(from, to) > high)
    throw new Unsupported("/Domain")
  const first = value.has("C0") ? numbersOf(value.get("C0"), count) : [0]
  const last = value.has("C1") ? numbersOf(value.get("C1"), count) : [1]
  if (first.length !== count || last.length !== count)
    throw new Unsupported("/C0")
  return { start: from, end: to, from, to, first, last, exponent }
}

/**
 * Whether a form with these attributes is a group: something that is drawn on
 * its own first, and then goes onto the page as one picture. In one that is not
 * `isolated`, blend modes also see what is below it.
 */
export function groupOf(
  attributes: PdfDictionary
): "none" | "isolated" | "open" {
  only(attributes, ["Group"])
  const group = attributes.get("Group")
  if (group === undefined) return "none"
  if (!(group instanceof Map)) throw new Unsupported("/Group")
  only(group, ["Type", "S", "I", "K", "CS"])
  const space = group.get("CS")
  if (
    !isName(group.get("S"), "Transparency") ||
    (group.get("K") ?? false) !== false ||
    (space !== undefined && !countOf(space))
  ) {
    throw new Unsupported("/Group")
  }
  const isolated = group.get("I") ?? false
  if (typeof isolated !== "boolean") throw new Unsupported("/Group")
  return isolated ? "isolated" : "open"
}

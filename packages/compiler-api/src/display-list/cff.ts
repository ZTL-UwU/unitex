import type { Bytes } from "@unitex/project-model"

/**
 * What a pen does, in font units with `y` upward: 2 numbers move it, 4 draw a
 * line to the last two, and 6 draw a curve.
 */
export type Outline = number[][]

/** Writes the outlines as a CFF table, the inside of an OpenType font. */
export function writeCff(outlines: Outline[], box: number[]): Bytes {
  const codes = outlines.map(charString)
  // Every glyph must have a name, and a number for it after the standard ones.
  const names = outlines.slice(1).map((_, i) => ascii(`g${i}`))
  const charset = [2, ...short(standardStrings), ...short(names.length - 1)]
  const privateDict = [...dictNumber(0), 20]

  const header = [1, 0, 4, 4]
  const name = index([ascii("F")])
  const strings = index(names)
  const subroutines = index([])
  /** Its numbers have a fixed length, so the offsets do not change its size. */
  const top = (charsetAt: number, glyphsAt: number, privateAt: number) =>
    index([
      [
        ...box.flatMap(dictNumber),
        5,
        ...dictNumber(charsetAt),
        15,
        ...dictNumber(glyphsAt),
        17,
        ...dictNumber(privateDict.length),
        ...dictNumber(privateAt),
        18,
      ],
    ])
  const charsetAt =
    header.length +
    name.length +
    top(0, 0, 0).length +
    strings.length +
    subroutines.length
  const privateAt = charsetAt + charset.length
  const glyphsAt = privateAt + privateDict.length
  return concat([
    header,
    name,
    top(charsetAt, glyphsAt, privateAt),
    strings,
    subroutines,
    charset,
    privateDict,
    index(codes),
  ])
}

const standardStrings = 391

type Part = ArrayLike<number>

function concat(parts: Part[]): Bytes {
  const size = parts.reduce((sum, { length }) => sum + length, 0)
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

const ascii = (text: string) =>
  Array.from(text, (character) => character.charCodeAt(0))
const short = (value: number) => [(value >> 8) & 0xff, value & 0xff]
const long = (value: number) => [
  (value >> 24) & 0xff,
  (value >> 16) & 0xff,
  ...short(value),
]
const dictNumber = (value: number) => [29, ...long(value)]

function index(items: Part[]): Bytes {
  if (items.length === 0) return new Uint8Array(2)
  let offset = 1
  const offsets = [offset, ...items.map(({ length }) => (offset += length))]
  return concat([
    short(items.length),
    [4],
    offsets.flatMap(long),
    concat(items),
  ])
}

/** The program of a glyph. Every step is relative to the point before it. */
function charString(outline: Outline): Part {
  const code: number[] = []
  // Steps from rounded points, so that the roundings do not add up.
  let [x, y] = [0, 0]
  let isDrawing = false
  const step = (toX: number, toY: number) => {
    const [nextX, nextY] = [round(toX), round(toY)]
    code.push(...number(nextX - x), ...number(nextY - y))
    x = nextX
    y = nextY
  }
  outline.forEach((points, i) => {
    if (points.length === 2) {
      // Of several moves in a row only the last one counts.
      isDrawing = false
      if (outline[i + 1]?.length === 2) return
      if (i === outline.length - 1) return
    } else if (!isDrawing && outline[i - 1]?.length !== 2) {
      // Every path starts with a move, also one that starts where it is.
      step(x, y)
      code.push(21)
    }
    if (points.length === 6) {
      step(points[0]!, points[1]!)
      step(points[2]!, points[3]!)
    }
    step(...(points.slice(-2) as [number, number]))
    code.push(points.length === 2 ? 21 : points.length === 4 ? 5 : 8)
    if (points.length > 2) isDrawing = true
  })
  code.push(14)
  return code
}

/** To 1/64 of a unit, which 16 bits after the point hold exactly. */
const round = (value: number) =>
  Math.round(Math.max(-16000, Math.min(16000, value)) * 64) / 64

function number(value: number): number[] {
  if (Number.isInteger(value)) {
    if (Math.abs(value) <= 107) return [value + 139]
    if (Math.abs(value) <= 1131) {
      const rest = Math.abs(value) - 108
      return [(value > 0 ? 247 : 251) + (rest >> 8), rest & 0xff]
    }
    if (Math.abs(value) < 32768) return [28, ...short(value)]
  }
  return [255, ...long(Math.round(value * 65536))]
}

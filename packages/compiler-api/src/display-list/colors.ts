import { type DisplayList, isPlain, type Item } from "./format.ts"
import { numbers } from "./read.ts"

/** Red, green and blue from 0 to 255. */
export type Rgb = readonly [number, number, number]

export const black: Rgb = [0, 0, 0]

/** Capitals set the colour of lines. */
const operands: Record<string, number> = {
  g: 1,
  rg: 3,
  k: 4,
  G: 1,
  RG: 3,
  K: 4,
}

/**
 * The colours that PDF operators such as `1 0 0 rg 1 0 0 RG` set for text and
 * areas, and for lines. Null if they do something else, such as transparency.
 */
export function readColors(data: string): { fill?: Rgb; stroke?: Rgb } | null {
  const colors: { fill?: Rgb; stroke?: Rgb } = {}
  let words: string[] = []
  for (const word of data.trim().split(/\s+/)) {
    if (!/^[A-Za-z]+$/.test(word)) {
      words.push(word)
      continue
    }
    const values = words.length > 0 ? numbers(words.join(" ")) : []
    words = []
    if (operands[word] !== values.length) return null
    colors[word === word.toLowerCase() ? "fill" : "stroke"] = toRgb(values)
  }
  return words.length === 0 ? colors : null
}

/** Only the colour of text. */
export const readColor = (data: string): Rgb | null =>
  readColors(data)?.fill ?? null

/** From one number for grey, three for a screen or four for a printer. */
export function toRgb(values: readonly number[]): Rgb {
  const [a = 0, b = a, c = a, k] = values.map((value) =>
    Math.min(1, Math.max(0, value))
  )
  const color =
    k === undefined ? [a, b, c].map((v) => v * 255) : cmyk(a, b, c, k)
  return color.map((value) =>
    Math.round(Math.min(255, Math.max(0, value)))
  ) as unknown as Rgb
}

/**
 * How PDF.js shows the colours of printers, so that pages look the same whether
 * they come from here or from the PDF. The numbers are from its DeviceCmykCS,
 * Copyright 2012 Mozilla Foundation, Apache License 2.0.
 */
const cmyk = (c: number, m: number, y: number, k: number) => [
  255 +
    c * (-4.3873324 * c + 54.4861519 * m + 18.822905 * y + 212.2566245 * k) -
    c * 285.2331026 +
    m * (1.7149763 * m - 5.6096737 * y - 17.8738709 * k - 5.4970064) +
    y * (-2.521734 * y - 21.2489233 * k + 17.5119271) +
    k * (-21.8612215 * k - 189.4818084),
  255 +
    c * (8.8410414 * c + 60.118027 * m + 6.8714256 * y + 31.1591001 * k) -
    c * 79.2970845 +
    m * (-15.3103613 * m + 17.5752513 * y + 131.3525091 * k - 190.9453303) +
    y * (4.4443391 * y + 9.8632861 * k - 24.8674158) +
    k * (-20.7373255 * k - 187.8045371),
  255 +
    c * (0.8842522 * c + 8.0786775 * m + 30.8997831 * y - 0.2388324 * k) -
    c * 14.1835768 +
    m * (10.4959327 * m + 63.0237849 * y + 50.6069577 * k - 112.2388425) +
    y * (0.0329604 * y + 115.6038445 * k - 193.5820936) +
    k * (-22.3381681 * k - 180.1261397),
]

/**
 * Whether a list says everything that there is to see. If not, the page, or the
 * paragraph, has to come from the PDF. Its fonts must also be there: see
 * `fontPreparer`.
 */
export function isDrawable({ flags, fonts, other, lines }: DisplayList) {
  const isKnown = (item: Item) =>
    item.type !== "unknown" &&
    (item.type !== "color" ||
      item.command === "pop" ||
      item.command === "keep" ||
      readColor(item.data) !== null)
  return (
    flags.length === 0 &&
    [...fonts.values()].every(isPlain) &&
    other.every(isKnown) &&
    lines.every(({ items }) => items.every(isKnown))
  )
}

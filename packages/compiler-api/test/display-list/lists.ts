import {
  type DisplayList,
  type Item,
  type Line,
  type ListFont,
  spPerPoint,
} from "../../src/display-list/index.ts"

export const points = (value: number) => Math.round(value * spPerPoint)

export const font = (change: Partial<ListFont> = {}): ListFont => ({
  size: points(10),
  subfont: 1,
  slant: 0,
  extend: 1000,
  squeeze: 1000,
  filename: "a.otf",
  name: "A",
  ...change,
})

/** Letters that are half an em wide, with gaps for spaces. In points. */
export function write(
  text: string,
  x: number,
  y: number,
  { id = 1, size = 10 } = {}
): Item {
  const glyphs = Array.from(text).flatMap((character, i) =>
    character === " "
      ? []
      : [
          character.codePointAt(0)!,
          7,
          points(x + (i * size) / 2),
          points(size / 2),
        ]
  )
  return {
    type: "glyphs",
    font: id,
    baseline: points(y),
    expansion: 0,
    glyphs: Int32Array.from(glyphs),
  }
}

export const line = (
  items: Item[],
  y: number,
  change: Partial<Line> = {}
): Line => ({
  x: points(20),
  baseline: points(y),
  width: points(200),
  height: points(8),
  depth: points(2),
  unit: null,
  row: 0,
  items,
  ...change,
})

export const page = (change: Partial<DisplayList> = {}): DisplayList => ({
  width: points(300),
  height: points(400),
  isPage: true,
  fonts: new Map([[1, font()]]),
  images: new Map(),
  flags: [],
  other: [],
  lines: [],
  ...change,
})

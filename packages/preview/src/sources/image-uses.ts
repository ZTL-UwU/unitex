import {
  apply,
  identity,
  type Item,
  type Matrix,
  multiply,
  transformed,
} from "@unitex/compiler-api/display-list"

import type { PlacedLine } from "./drawn-lines.ts"

/** A part of a picture, in fractions of its width and height. */
export interface PicturePart {
  x: number
  y: number
  width: number
  height: number
}

/** How a canvas shows one of the images of a list. */
export interface ImageUse {
  /** The size of the whole image in pixels, the largest one if it has several. */
  width: number
  height: number
  /** What the canvas has of it. */
  part: PicturePart
}

/** The images that are on the canvas, by their number in the list. */
export function imageUses(
  other: readonly Item[],
  lines: readonly PlacedLine[],
  base: Matrix,
  canvas: { width: number; height: number }
): Map<number, ImageUse> {
  const uses = new Map<number, ImageUse>()
  const walk = (items: readonly Item[], start: Matrix) => {
    const saved: Matrix[] = []
    let matrix = start
    for (const item of items) {
      if (item.type === "save") saved.push(matrix)
      else if (item.type === "restore") matrix = saved.pop() ?? start
      else if (item.type === "matrix") matrix = transformed(matrix, item)
      else if (item.type === "image") {
        const { index, x, y, width, height } = item
        // From the image, as a square of 1, to pixels.
        const place = multiply(matrix, [width, 0, 0, height, x, y])
        const toPixels = multiply(base, place)
        const part = partOn(canvas, toPixels)
        if (!part) continue
        const [a, b, c, d] = toPixels
        const before = uses.get(index)
        uses.set(index, {
          width: Math.max(before?.width ?? 0, Math.hypot(a, b)),
          height: Math.max(before?.height ?? 0, Math.hypot(c, d)),
          part: before ? around(before.part, part) : part,
        })
      }
    }
  }
  walk(other, identity)
  for (const { line, dx, dy } of lines) walk(line.items, [1, 0, 0, 1, dx, dy])
  return uses
}

/** What a canvas has of a square of 1 that is drawn like this. */
function partOn(
  canvas: { width: number; height: number },
  [a, b, c, d, e, f]: Matrix
): PicturePart | null {
  const size = a * d - b * c
  if (size === 0) return null
  const inverse: Matrix = [
    d / size,
    -b / size,
    -c / size,
    a / size,
    (c * f - d * e) / size,
    (b * e - a * f) / size,
  ]
  const corners = [0, canvas.width].flatMap((x) =>
    [0, canvas.height].map((y) => apply(inverse, x, y))
  )
  const range = (values: number[]) => {
    const start = Math.max(0, Math.min(...values))
    return [start, Math.min(1, Math.max(...values)) - start] as const
  }
  const [x, width] = range(corners.map(([x]) => x))
  const [y, height] = range(corners.map(([, y]) => y))
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

function around(a: PicturePart, b: PicturePart): PicturePart {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)]
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

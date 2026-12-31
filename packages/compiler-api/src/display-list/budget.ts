import { spPerPoint } from "./format.ts"
import { apply, type Matrix } from "./geometry.ts"

export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export const common = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
})

/** The box around these places, x and y in turn, after a matrix. */
export function around(matrix: Matrix, places: readonly number[]): Box {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = 0; i < places.length; i += 2) {
    const [x, y] = apply(matrix, places[i]!, places[i + 1]!)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return { left, top, right, bottom }
}

/**
 * How much longer than to fill it with a colour a browser takes for an area:
 * to change the colour in it, to mix it with what is below, to draw on a canvas
 * of its own first, or to do that and send it through a mask.
 */
export const weights = { fill: 1, shading: 8, blend: 10, group: 20, mask: 40 }
/** What one dash costs, as the length of a line without any. */
export const dashLength = 8 * spPerPoint
/** The same for a point of an outline, compared to a line along it. */
export const lengths = { stroke: 1, clip: 1, fill: 4 }

/**
 * What all the drawings of a list have at most together. A page with more comes
 * from the PDF. A plot with 50,000 points stays well below. The largest that
 * this lets through take a quarter of a second on a usual screen, and
 * `docs/spikes/N5-drawings.md` says how that was measured.
 */
export class Budget {
  private items = 100_000
  private numbers = 400_000
  /** In sizes of the page. */
  private areas = 500
  private length = 1_000_000 * spPerPoint
  private readonly page: number
  /** What there is to draw on. */
  readonly box: Box

  constructor(width: number, height: number) {
    this.box = { left: 0, top: 0, right: width, bottom: height }
    this.page = Math.max(width * height, 1)
  }

  take(items: number, numbers = 0): void {
    this.items -= items
    this.numbers -= numbers
    this.check()
  }
  area(box: Box, weight: number): void {
    const { left, top, right, bottom } = common(box, this.box)
    if (left >= right || top >= bottom) return
    this.areas -= (weight * (right - left) * (bottom - top)) / this.page
    this.check()
  }
  outline(length: number, weight: number): void {
    this.length -= length * weight
    this.check()
  }

  private check(): void {
    if (Math.min(this.items, this.numbers, this.areas, this.length) < 0)
      throw new TypeError("Malformed list: too much to draw")
  }
}

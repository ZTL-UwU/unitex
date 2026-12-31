import { type Form, type Item, pathSteps } from "./format.ts"

/** x' = a·x + c·y + e and y' = b·x + d·y + f, as in a canvas. */
export type Matrix = readonly [number, number, number, number, number, number]
export const identity: Matrix = [1, 0, 0, 1, 0, 0]

/** First `second`, then `first`: as a canvas multiplies. */
export const multiply = (first: Matrix, second: Matrix): Matrix => {
  const [a, b, c, d, e, f] = first
  const [g, h, i, j, k, l] = second
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ]
}

export const apply = (matrix: Matrix, x: number, y: number) =>
  [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ] as const

/** What undoes a matrix. Null if it leaves nothing to see. */
export function inverse([a, b, c, d, e, f]: Matrix): Matrix | null {
  const size = a * d - b * c
  if (size === 0) return null
  return [
    d / size,
    -b / size,
    -c / size,
    a / size,
    (c * f - d * e) / size,
    (b * e - a * f) / size,
  ]
}

export const move = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y]

/** The matrix after an item of the type `matrix` or `transform`. */
export function transformed(
  current: Matrix,
  item: Extract<Item, { type: "matrix" | "transform" }>
): Matrix {
  if (item.type === "transform") return multiply(current, item.matrix)
  const { x, y, matrix } = item
  // Upward is positive in the item and negative here.
  const [a, b, c, d] = [matrix[0], -matrix[1], -matrix[2], matrix[3]]
  const [e, f] = [x - (a * x + c * y), y - (b * x + d * y)]
  return multiply(current, [a, b, c, d, e, f])
}

/** From one side to the other. Empty if `right` is not right of `left`. */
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
export function around(matrix: Matrix, places: ArrayLike<number>): Box {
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

/** The corners of a box, x and y in turn. */
export function cornersOf(box: {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}): number[] {
  const [right, bottom] = [box.x + box.width, box.y + box.height]
  return [box.x, box.y, right, box.y, right, bottom, box.x, bottom]
}

/** All that a form can reach, from its own top left corner. */
export const reachOf = ({ width, height, margin }: Omit<Form, "items">) => ({
  x: -margin,
  y: -margin,
  width: width + 2 * margin,
  height: height + 2 * margin,
})

/** How long an outline is about, with the handles of its curves, and its box. */
export function measure(
  matrix: Matrix,
  path: readonly number[]
): { length: number; box: Box } {
  const { moveTo, curveTo, close } = pathSteps
  const places: number[] = []
  let [length, x, y] = [0, 0, 0]
  for (let i = 0; i < path.length;) {
    const step = path[i++]
    const end = i + (step === curveTo ? 6 : step === close ? 0 : 2)
    for (; i < end; i += 2) {
      const [left, top] = apply(matrix, path[i]!, path[i + 1]!)
      if (step !== moveTo) length += Math.hypot(left - x, top - y)
      ;[x, y] = [left, top]
      places.push(x, y)
    }
  }
  return { length, box: around(identity, places) }
}

/** Whether it stretches some directions more than others. */
export function isUneven([a, b, c, d]: Matrix): boolean {
  const [across, down] = [a * a + b * b, c * c + d * d]
  const allowed = 0.01 * Math.max(across, down)
  return Math.abs(across - down) > allowed || Math.abs(a * c + b * d) > allowed
}

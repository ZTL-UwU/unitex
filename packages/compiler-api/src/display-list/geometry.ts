import type { Item } from "./format.ts"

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

/** The matrix after an item of the type `matrix`. */
export function transformed(
  current: Matrix,
  { x, y, matrix }: Extract<Item, { type: "matrix" }>
): Matrix {
  // Upward is positive in the item and negative here.
  const [a, b, c, d] = [matrix[0], -matrix[1], -matrix[2], matrix[3]]
  const [e, f] = [x - (a * x + c * y), y - (b * x + d * y)]
  return multiply(current, [a, b, c, d, e, f])
}

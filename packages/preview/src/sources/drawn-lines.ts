import type { DrawnPart } from "@unitex/compiler-api"
import type { DisplayList, Line } from "@unitex/compiler-api/display-list"

/** A line to show, and how far from its place in the list. */
export interface PlacedLine {
  line: Line
  dx: number
  dy: number
}

/**
 * The lines of a part that the page shows. A line has one place at most, so that
 * a short message cannot ask for more drawing than its lists have.
 */
export function placedLines(
  { rows, hidden }: DrawnPart,
  { lines }: DisplayList
): PlacedLine[] {
  if (!rows) {
    const without = new Set(hidden)
    return lines.flatMap((line, i) =>
      without.has(i) ? [] : [{ line, dx: 0, dy: 0 }]
    )
  }
  const left = new Map(lines.entries())
  return rows.flatMap(({ line: number, x, y }) => {
    const line = left.get(number)
    left.delete(number)
    return line ? [{ line, dx: x - line.x, dy: y - line.baseline }] : []
  })
}

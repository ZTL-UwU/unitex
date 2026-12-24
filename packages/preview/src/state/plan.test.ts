import { describe, expect, test } from "vitest"

import { Layout } from "./layout.ts"
import { maxPage, maxTotal, planDrawings } from "./plan.ts"

const size = { width: 595.28, height: 841.89 }
const layoutAt = (zoom: number, view: { width: number }, ratio: number) =>
  new Layout(
    Array.from({ length: 300 }, () => size),
    (zoom * 96) / 72,
    view.width,
    ratio
  )

/** Plans for a view in the middle of a page in the middle of the document. */
function plan(zoom: number, ratio: number, canDrawParts: boolean) {
  const view = { width: 1200, height: 900 }
  const layout = layoutAt(zoom, view, ratio)
  const top = layout.tops[150]! + 0.4 * layout.sizes[150]!.height
  const area = { left: layout.left(150) + 100, top, ...view }
  const near = layout.pagesBetween(top - view.height, top + 2 * view.height)!
  const drawings = planDrawings(layout, area, near, ratio, canDrawParts)
  const pixels = [...drawings.values()].flatMap(({ scale, detail }) => [
    size.width * size.height * scale ** 2,
    detail ? detail.pixelWidth * detail.pixelHeight : 0,
  ])
  return { drawings, pixels, ideal: layout.scale * ratio, layout, area }
}

describe("planDrawings", () => {
  test("draws all pages near the view as sharp as the screen", () => {
    const { drawings, ideal } = plan(1, 2, true)
    expect(drawings.size).toBeGreaterThan(2)
    for (const { scale, detail } of drawings.values()) {
      expect(scale).toBeCloseTo(ideal)
      expect(detail).toBeUndefined()
    }
  })

  test("the page in the middle comes first", () => {
    expect([...plan(1, 1, true).drawings.keys()][0]).toBe(150)
  })

  test("stays within its memory at every zoom and on every screen", () => {
    for (const zoom of [0.1, 0.25, 0.5, 1, 2, 3, 4, 5]) {
      for (const ratio of [1, 1.5, 2, 3, 4]) {
        for (const canDrawParts of [true, false]) {
          const { pixels, drawings } = plan(zoom, ratio, canDrawParts)
          expect(Math.max(...pixels)).toBeLessThanOrEqual(maxPage * 1.001)
          const total = pixels.reduce((a, b) => a + b, 0)
          expect(total).toBeLessThanOrEqual(maxTotal * 1.001)
          expect(drawings.has(150)).toBe(true)
        }
      }
    }
  })

  test("draws the part in view alone where a whole page is too large", () => {
    const { drawings, ideal, area, layout } = plan(5, 3, true)
    const { scale, detail } = drawings.get(150)!
    expect(scale).toBeLessThan(ideal)
    expect(detail!.scale).toBeCloseTo(ideal)
    const left = layout.left(150) + detail!.x * layout.scale
    const top = layout.tops[150]! + detail!.y * layout.scale
    expect(left).toBeLessThanOrEqual(area.left)
    expect(top).toBeLessThanOrEqual(area.top)
    expect(left + detail!.width * layout.scale).toBeGreaterThanOrEqual(
      area.left + area.width
    )
    expect(plan(5, 3, false).drawings.get(150)!.detail).toBeUndefined()
  })
})

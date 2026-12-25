import { expect, test } from "vitest"

import { above, gap } from "./layout.ts"
import {
  fullSize,
  nextZoom,
  wheelFactor,
  zoomFactor,
  zoomSteps,
} from "./zoom.ts"

const page = { width: 600, height: 800 }

test("steps go up and down, also from between two of them", () => {
  expect(nextZoom(1, 1)).toBe(1.25)
  expect(nextZoom(1, -1)).toBe(0.75)
  expect(nextZoom(0.6, 1)).toBe(0.75)
  expect(nextZoom(0.6, -1)).toBe(0.5)
  // Shown as 100%, so the next step is not 100% again.
  expect(nextZoom(0.9996, 1)).toBe(1.25)
  expect(nextZoom(zoomSteps.at(-1)!, 1)).toBe(zoomSteps.at(-1))
})

test("a page fits with space around it", () => {
  const view = { width: 500, height: 400 }
  const width = zoomFactor("width", page, view) * fullSize * page.width
  expect(width).toBeCloseTo(500 - 2 * gap)
  const height = zoomFactor("page", page, view) * fullSize * page.height
  expect(height).toBeCloseTo(400 - above - gap)
})

test("no view is too small and no zoom too large", () => {
  expect(zoomFactor("width", page, { width: 0, height: 0 })).toBe(0.1)
  expect(zoomFactor(99, page, page)).toBe(5)
})

test("a mouse wheel and a trackpad zoom by sensible amounts", () => {
  expect(wheelFactor(-120, 0)).toBeLessThan(2)
  expect(wheelFactor(-3, 1)).toBeLessThan(2)
  expect(wheelFactor(-2, 0)).toBeCloseTo(1.02, 2)
  expect(wheelFactor(5, 0) * wheelFactor(-5, 0)).toBeCloseTo(1)
})

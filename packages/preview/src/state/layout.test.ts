import { describe, expect, test } from "vitest"

import {
  above,
  gap,
  heightOf,
  knownSizes,
  Layout,
  placeAt,
  usualSize,
} from "./layout.ts"

const a4 = { width: 595.28, height: 841.89 }
const pages = (count: number, first = a4) =>
  Array.from({ length: count }, (_, i) => (i === 0 ? first : a4))

describe("Layout", () => {
  test("every side lies on a whole device pixel", () => {
    for (const ratio of [1, 1.25, 1.5, 2, 2.625]) {
      const layout = new Layout(pages(20), 0.7371, 501, ratio)
      for (let page = 0; page < layout.count; page++) {
        const { width, height } = layout.sizes[page]!
        for (const side of [
          layout.left(page),
          layout.tops[page]!,
          width,
          height,
        ]) {
          const pixels = side * ratio
          expect(Math.abs(pixels - Math.round(pixels))).toBeLessThan(1e-6)
        }
      }
    }
  })

  test("a taller first page moves all others by the same whole pixels", () => {
    const [before, after] = [a4, { width: 595.28, height: 1000.3 }].map(
      (first) => new Layout(pages(100, first), 0.8123, 500, 1)
    )
    const moved = after!.tops.map((top, i) => top - before!.tops[i]!)
    expect(new Set(moved.slice(1)).size).toBe(1)
    expect(Number.isInteger(moved[1])).toBe(true)
  })

  test("finds pages by height", () => {
    const layout = new Layout(
      [
        { width: 100, height: 100 },
        { width: 100, height: 50 },
        { width: 100, height: 100 },
      ],
      1,
      400,
      1
    )
    // The controls float over the space before the first.
    expect(layout.tops[0]).toBe(above)
    // 68 to 168, 184 to 234, 250 to 350.
    expect([0, 168, 169, 233, 234, 5000].map((y) => layout.pageAt(y))).toEqual([
      0, 1, 1, 1, 2, 2,
    ])
    expect(layout.pagesBetween(0, 184)).toEqual({ first: 0, last: 0 })
    expect(layout.pagesBetween(0, 185)).toEqual({ first: 0, last: 1 })
    expect(layout.pagesBetween(169, 183)).toBeNull()
    expect(layout.pagesBetween(352, 452)).toBeNull()
    expect(layout.mainPage(152, 302)).toBe(2)
    expect(layout.mainPage(72, 252)).toBe(0)
    expect(layout.height).toBe(350 + gap)
  })

  test("centres pages, and is wider than the view if they are", () => {
    const sizes = [
      { width: 100, height: 10 },
      { width: 300, height: 10 },
    ]
    const wide = new Layout(sizes, 1, 500, 1)
    expect([wide.width, wide.left(0), wide.left(1)]).toEqual([500, 200, 100])
    const narrow = new Layout(sizes, 1, 200, 1)
    expect([narrow.width, narrow.left(1)]).toEqual([332, 16])
  })

  test("an empty document has a layout", () => {
    const layout = new Layout([], 1, 500, 1)
    expect(layout.pagesBetween(0, 100)).toBeNull()
    expect(layout.mainPage(0, 100)).toBe(0)
  })
})

test("a place stays right in a layout of another scale", () => {
  const small = new Layout(pages(10), 0.5, 500, 1)
  const large = new Layout(pages(10), 1.7, 500, 1)
  for (const y of [3, 100, 437, 440, 1234, 4000]) {
    const place = placeAt(small, y)
    expect(heightOf(small, place)).toBeCloseTo(y)
    // The space between pages does not zoom.
    const there = heightOf(large, place)
    expect(large.pageAt(there)).toBe(small.pageAt(y))
  }
})

test("pages that are not there yet are as large as the one before", () => {
  const [small, large] = [
    { width: 1, height: 1 },
    { width: 2, height: 2 },
  ]
  expect(knownSizes([undefined, small, undefined, large, undefined])).toEqual([
    small,
    small,
    small,
    large,
    large,
  ])
})

test("one odd page does not change the usual size", () => {
  const poster = { width: 2000, height: 3000 }
  expect(usualSize([poster, a4, a4])).toBe(a4)
})

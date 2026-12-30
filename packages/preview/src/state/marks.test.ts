import { expect, test } from "vitest"

import { markAt, type PageMark } from "./marks.ts"

const mark = (id: string, y: number, height: number): PageMark => ({
  id,
  kind: "added",
  boxes: [{ page: 0, x: 50, y, width: 100, height }],
  bars: [{ page: 0, x: 50, y, height }],
  people: [],
})

test("finds the innermost mark, and one by its line in the margin", () => {
  const marks = [mark("large", 100, 50), mark("small", 110, 10)]
  expect(markAt(marks, { page: 0, x: 60, y: 115 })).toBe("small")
  expect(markAt(marks, { page: 0, x: 60, y: 140 })).toBe("large")
  expect(markAt(marks, { page: 0, x: 40, y: 140 })).toBe("large")
  expect(markAt(marks, { page: 0, x: 60, y: 200 })).toBeNull()
  expect(markAt(marks, { page: 1, x: 60, y: 115 })).toBeNull()
})

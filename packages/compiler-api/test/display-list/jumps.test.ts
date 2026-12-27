import type { ProjectPath } from "@unitex/project-model"
import { describe, expect, test, vi } from "vitest"

import {
  type Line,
  readDisplayList,
  spPerPoint,
} from "../../src/display-list/index.ts"
import {
  type JumpPart,
  Jumps,
  type JumpSource,
  type SourceUnit,
} from "../../src/display-list/jumps.ts"
import { writeDisplayList } from "../../src/display-list/write.ts"
import { line, page, write } from "./lists.ts"

const main = "main.tex" as ProjectPath
const text = String.raw`\section{Tides} % Tides
The water comes, % the water
and the \emph{water} goes.

Nothing \textbf{here} is the same word twice.\footnote{Really twice.}

\begin{center}
  A line in the middle.
\end{center}`

const units = new Map<number, SourceUnit>([
  [1, { path: main, first: 1, last: 1 }],
  [2, { path: main, first: 2, last: 3 }],
  [3, { path: main, first: 5, last: 5 }],
  [4, { path: main, first: 8, last: 8 }],
])

const row = (words: string, y: number, unit: number | null, number = 1): Line =>
  line([write(words, 20, y)], y, { unit, row: number })
const partOf = (lines: Line[], change: Partial<JumpPart> = {}): JumpPart => ({
  list: writeDisplayList(page({ lines, isPage: change.rows === undefined })),
  rows: null,
  hidden: [],
  ...change,
})
const first = partOf([
  row("1 Tides", 40, 1),
  row("The water comes, and", 60, 2),
  row("the water goes.", 72, 2, 2),
])
const second = partOf([
  row("Nothing here is the same word", 40, 3),
  row("twice.", 52, 3, 2),
  row("A line in the middle.", 80, 4),
  row("1 Really twice.", 380, null),
])
const jumpsOf = (change: Partial<JumpSource> = {}) =>
  new Jumps({
    units,
    text: (path) => (path === main ? text : undefined),
    pages: [{ parts: [first] }, { parts: [second] }],
    texts: () => ({}),
    ...change,
  })
const to = (jumps: Jumps, line: number, column?: number) =>
  jumps
    .sourceToPage({ path: main, line, column })
    .map(({ page, x, y }) => [page, Math.round(x), Math.round(y)])

describe("from the source to the page", () => {
  test("finds the words of a line, those at the cursor first", () => {
    const jumps = jumpsOf()
    // "The water comes," and then "and the water goes.", which has two rows.
    expect(to(jumps, 2)).toEqual([[0, 20, 52]])
    expect(to(jumps, 3, 2)).toEqual([
      [0, 105, 52],
      [0, 20, 64],
    ])
    expect(to(jumps, 3, 16)).toEqual([
      [0, 20, 64],
      [0, 105, 52],
    ])
    const [box] = jumps.sourceToPage({ path: main, line: 2 })
    expect(box!.width).toBeCloseTo(75, 0)
    expect(box!.height).toBeCloseTo(10, 0)
  })

  test("a line without text of its own leads to the text near it", () => {
    const jumps = jumpsOf()
    expect(to(jumps, 7)).toEqual([[1, 20, 72]])
    expect(to(jumps, 9)).toEqual([[1, 20, 72]])
    expect(to(jumps, 40)).toEqual([])
    const other = "other.tex" as ProjectPath
    expect(jumps.sourceToPage({ path: other, line: 1 })).toEqual([])
  })

  test("a unit whose end is before its start has its first line", () => {
    const at = (first: number, last: number) =>
      jumpsOf({ units: new Map([[2, { path: main, first, last }]]) })
    for (const jumps of [at(2, 1), at(2, 0)]) {
      expect(to(jumps, 1)).toEqual([[0, 20, 52]])
      expect(to(jumps, 2)).toEqual([[0, 20, 52]])
      const place = { path: main, line: 2, column: 5 }
      expect(jumps.pageToSource({ page: 0, x: 45, y: 58 })).toEqual(place)
    }
    expect(to(at(0, -1), 1)).toEqual([[0, 20, 52]])
    const without = new Map([[2, { path: main, first: 5, last: 1 }]])
    const jumps = jumpsOf({ units: without, text: () => undefined })
    const place = { path: main, line: 5 }
    expect(jumps.pageToSource({ page: 0, x: 45, y: 70 })).toEqual(place)
  })

  test("a unit can have several paragraphs on several pages", () => {
    const jumps = jumpsOf({
      units: new Map([[1, { path: main, first: 1, last: 3 }]]),
      same: new Map([[7, 1]]),
      text: () => "One page.\n\\newpage\nOther page.",
      pages: [
        { parts: [partOf([row("One page.", 40, 1)])] },
        { parts: [partOf([row("Other page.", 40, 7)])] },
      ],
    })
    expect(to(jumps, 1)).toEqual([[0, 20, 32]])
    expect(to(jumps, 3)).toEqual([[1, 20, 32]])
    expect(jumps.pageToSource({ page: 1, x: 25, y: 38 })).toEqual({
      path: main,
      line: 3,
      column: 1,
    })
  })

  test("without the text of the file, the line's share of the unit counts", () => {
    const jumps = jumpsOf({ text: () => undefined })
    expect(to(jumps, 2)).toEqual([[0, 20, 52]])
    expect(to(jumps, 3)).toEqual([[0, 20, 64]])
  })
})

describe("from the page to the source", () => {
  test("finds the word", () => {
    const jumps = jumpsOf()
    const at = (page: number, x: number, y: number) =>
      jumps.pageToSource({ page, x, y })
    expect(at(0, 45, 58)).toEqual({ path: main, line: 2, column: 5 })
    // "water" in the second row is the one in \emph.
    expect(at(0, 45, 70)).toEqual({ path: main, line: 3, column: 15 })
    // Beside the text, the nearest word counts.
    expect(at(0, 290, 41)).toEqual({ path: main, line: 1, column: 10 })
    expect(at(1, 0, 53)).toEqual({ path: main, line: 5, column: 40 })
    expect(at(7, 0, 0)).toBeNull()
  })

  test("a footnote belongs to the text whose words it has", () => {
    const place = jumpsOf().pageToSource({ page: 1, x: 40, y: 378 })
    expect(place).toEqual({ path: main, line: 5, column: 56 })
  })
})

test("a paragraph that was typeset alone is where its rows are", () => {
  const live = partOf([row("The water rises, and", 5, null)], {
    unit: 2,
    rows: [
      {
        line: 0,
        x: Math.round(50 * spPerPoint),
        y: Math.round(200 * spPerPoint),
      },
      { line: 9, x: 0, y: 0 },
    ],
  })
  const jumps = jumpsOf({
    text: () => text.replace("comes", "rises"),
    pages: [{ parts: [{ ...first, hidden: [1, 2] }, live] }],
  })
  // Lines are drawn from their left end, wherever that was before.
  expect(to(jumps, 2)).toEqual([[0, 50, 192]])
  expect(jumps.pageToSource({ page: 0, x: 110, y: 198 })).toEqual({
    path: main,
    line: 2,
    column: 11,
  })
})

test("no word with many marks is sorted", () => {
  const word = `e${"\u0316\u0301".repeat(5000)}`
  const normalize = vi.spyOn(String.prototype, "normalize")
  const jumps = jumpsOf({ text: () => `Tides\n${word}` })
  jumps.sourceToPage({ path: main, line: 2 })
  const lengths = normalize.mock.contexts.map((text) => String(text).length)
  normalize.mockRestore()
  expect(lengths.length).toBeGreaterThan(0)
  expect(Math.max(...lengths)).toBeLessThan(20)
})

test("reads a page only when a jump needs it", () => {
  const text = vi.fn(() => undefined)
  const broken = { list: new Uint8Array(3), rows: null, hidden: [] }
  const jumps = jumpsOf({ text, pages: [{ parts: [broken] }] })
  expect(text).not.toHaveBeenCalled()
  expect(() => jumps.pageToSource({ page: 0, x: 0, y: 0 })).toThrow(TypeError)
  expect(() => readDisplayList(broken.list)).toThrow(TypeError)
})

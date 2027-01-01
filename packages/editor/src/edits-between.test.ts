import { expect, test } from "vitest"

import { editsBetween, offsetAfter, type OffsetEdit } from "./edits-between.ts"

function apply(text: string, edits: OffsetEdit[]): string {
  let result = ""
  let done = 0
  for (const { from, to, text: added } of edits) {
    expect(from).toBeGreaterThanOrEqual(done)
    result += text.slice(done, from) + added
    done = to
  }
  return result + text.slice(done)
}

test("changes only what differs", () => {
  expect(editsBetween("a {\nb\n}\n\n\nc  \n", "a {\n  b\n}\n\nc\n")).toEqual([
    { from: 4, to: 4, text: "  " },
    { from: 9, to: 10, text: "" },
    { from: 11, to: 13, text: "" },
  ])
  expect(editsBetween("same\n", "same\n")).toEqual([])
  // As for a table in Typst.
  const table = editsBetween(
    "#table(columns:3,[a],[b])\nThe rest",
    "#table(\n  columns: 3,\n  [a], [b],\n)\nThe rest"
  )
  expect(table.map(({ text }) => text)).toEqual([
    "\n  ",
    " ",
    "\n  ",
    " ",
    ",\n",
  ])
})

test("leads from any text to any other", () => {
  let seed = 11
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
  const pieces = ["a", "b", " ", "  ", "\n", "\n\n", "{", "}", "word", "😀"]
  const some = (length: number) =>
    Array.from({ length }, () => pieces[random(pieces.length)]).join("")
  for (let round = 0; round < 500; round++) {
    const before = some(random(60))
    const after =
      round % 2 ? some(random(60)) : before.replace(/[ab]/g, () => some(2))
    expect(apply(before, editsBetween(before, after))).toBe(after)
  }
})

test("is quick enough for a book", () => {
  const before = "\\item Some words of a list.\n\n\n".repeat(10_000)
  const after = "  \\item Some words of a list.\n\n".repeat(10_000)
  const start = performance.now()
  expect(apply(before, editsBetween(before, after)).length).toBe(after.length)
  expect(performance.now() - start).toBeLessThan(2000)
})

test("knows where a caret is afterwards", () => {
  const before = "{\na b  \n\n\n}"
  const after = "{\n  a b\n\n}"
  const edits = editsBetween(before, after)
  const moved = (at: number) => offsetAfter(edits, at)
  // Before a word, behind it, in the spaces that go, and at the end.
  expect(moved(before.indexOf("a"))).toBe(after.indexOf("a"))
  expect(moved(before.indexOf("b") + 1)).toBe(after.indexOf("b") + 1)
  expect(moved(before.indexOf("b") + 2)).toBe(after.indexOf("b") + 1)
  expect(moved(before.length)).toBe(after.length)
  expect(moved(0)).toBe(0)
})

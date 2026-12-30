import type { DiffRow, Piece } from "@unitex/history"
import { describe, expect, test } from "vitest"

import {
  hasMarks,
  type Item,
  layOut,
  placeOf,
  rowAt,
  stretches,
  textOf,
} from "./rows.ts"

const same = (text: string): Piece => ({ text, state: "same" })
/** Letters are rows: `.` stays, `a` was added and `r` removed. */
function rowsFrom(letters: string): DiffRow[] {
  let line = 0
  let lineBefore = 0
  return [...letters].map((letter) => ({
    kind: letter === "a" ? "added" : letter === "r" ? "removed" : "same",
    line: letter === "r" ? null : ++line,
    lineBefore: letter === "a" ? null : ++lineBefore,
    pieces: [same("text")],
    change: letter === "." ? null : letter,
  }))
}
const closed = { open: new Set<string>(), isFull: false }
const show = (items: Item[]) =>
  items.map((item) =>
    item.type === "rows"
      ? `${item.start}-${item.end}`
      : "count" in item
        ? `${item.type} ${item.count}`
        : item.type
  )

describe("what is drawn", () => {
  const file = { status: "changed" as const, rows: rowsFrom("......a......") }

  test("unchanged lines are folded, but not next to a change", () => {
    expect(show(layOut(file, "a", null, closed))).toEqual([
      "skipped 4",
      "4-6",
      "change",
      "6-9",
      "skipped 4",
    ])
  })
  test("a fold opens alone, or all of them", () => {
    const [first] = layOut(file, null, null, closed)
    const open = new Set([(first as { key: string }).key])
    expect(show(layOut(file, null, null, { open, isFull: false }))).toEqual([
      "0-9",
      "skipped 4",
    ])
    expect(show(layOut(file, null, null, { ...closed, isFull: true }))).toEqual(
      ["0-13"]
    )
  })
  test("three lines are not worth a fold", () => {
    const rows = rowsFrom("a.......a")
    expect(
      show(layOut({ status: "changed", rows }, null, null, closed))
    ).toEqual(["0-9"])
  })
  test("of a long deletion, the first lines are there", () => {
    const rows = rowsFrom("r".repeat(11))
    expect(
      show(layOut({ status: "changed", rows }, null, null, closed))
    ).toEqual(["0-3", "rest 8"])
  })
  test("of a long new file too", () => {
    const rows = rowsFrom("a".repeat(13))
    expect(show(layOut({ status: "new", rows }, null, null, closed))).toEqual([
      "0-8",
      "rest 5",
    ])
  })
  test("what was reverted has its place, also at the end", () => {
    const rows = rowsFrom("........")
    expect(show(layOut({ status: "changed", rows }, null, 6, closed))).toEqual([
      "skipped 4",
      "4-6",
      "done",
      "6-8",
    ])
    expect(
      show(layOut({ status: "changed", rows }, null, 8, closed)).at(-1)
    ).toBe("done")
  })
})

test("a change is found again after it was reverted", () => {
  const before = rowsFrom("..aa..r..")
  // Someone wrote two lines at the top meanwhile.
  const after = rowsFrom("aa.........")
  expect(rowAt(after, placeOf(before, "a"))).toBe(4)
  expect(rowAt(after, placeOf(before, "r"))).toBe(6)
  expect(rowAt(after, placeOf(rowsFrom("..a"), "a"))).toBe(after.length)
})

describe("the text of a line", () => {
  const pieces: Piece[] = [
    same("one "),
    { text: "old", state: "removed" },
    { text: "new", state: "added" },
    same(" two"),
  ]
  const row: DiffRow = {
    kind: "mixed",
    line: 1,
    lineBefore: 1,
    pieces,
    change: "a",
  }
  const colour = (text: string, color: string | null) => ({
    text,
    color,
    isBold: false,
    isItalic: false,
  })

  test("is that of one of the two states", () => {
    expect(textOf(pieces, "earlier")).toBe("one old two")
    expect(textOf(pieces, "later")).toBe("one new two")
  })
  test("has colours across its pieces, and none in what was removed", () => {
    const colours = [colour("one n", "red"), colour("ew two", "blue")]
    const parts = stretches(row, colours).map(
      ({ text, color, state }) => `${text}|${color}|${state}`
    )
    expect(parts).toEqual([
      "one |red|same",
      "old|null|removed",
      "n|red|added",
      "ew|blue|added",
      " two|blue|same",
    ])
  })
  test("is plain if the colours are those of another text", () => {
    const parts = stretches(row, [colour("something else", "red")])
    expect(parts.every(({ color }) => color === null)).toBe(true)
    expect(parts.map(({ text }) => text)).toEqual(
      pieces.map(({ text }) => text)
    )
  })
  test("is only marked if a part of it stayed", () => {
    expect(hasMarks(row)).toBe(true)
    const added: DiffRow = { ...row, kind: "added", pieces: [pieces[2]!] }
    expect(hasMarks(added)).toBe(false)
    expect(hasMarks({ ...added, pieces: [pieces[2]!, same(".")] })).toBe(false)
  })
})

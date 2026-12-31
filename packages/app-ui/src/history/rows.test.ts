import type { Change, DiffRow, FileComparison, Piece } from "@unitex/history"
import { describe, expect, test } from "vitest"

import {
  cardsIn,
  hasMarks,
  type Item,
  layOut,
  placeOf,
  rowAt,
  stretches,
  textOf,
  withoutChanges,
} from "./rows.ts"

const same = (text: string): Piece => ({ text, state: "same" })
/** Letters are rows: `.` stays, a space too but is empty, `r` was removed, and others added. */
function rowsFrom(letters: string): DiffRow[] {
  let line = 0
  let lineBefore = 0
  return [...letters].map((letter) => ({
    kind:
      letter === "." || letter === " "
        ? "same"
        : letter === "r"
          ? "removed"
          : "added",
    line: letter === "r" ? null : ++line,
    lineBefore: /[.r ]/.test(letter) ? ++lineBefore : null,
    pieces: [same(letter === " " ? "" : "text")],
    change: /[. ]/.test(letter) ? null : letter,
  }))
}
const changeWith = (id: string, more: Partial<Change> = {}): Change => ({
  id,
  file: "file" as Change["file"],
  kind: id === "r" ? "removed" : "added",
  authors: [],
  start: 0,
  end: 0,
  place: { type: "heading", text: "" },
  added: "",
  removed: "",
  twin: null,
  was: null,
  revert: "possible",
  ...more,
})
/** Each letter is one change. */
const fileFrom = (
  letters: string,
  more: Record<string, Partial<Change>> = {}
) => ({
  status: "changed" as const,
  rows: rowsFrom(letters),
  changes: [...new Set(letters.replaceAll(/[. ]/g, ""))].map((id) =>
    changeWith(id, more[id])
  ),
})
const closed = { open: new Set<string>(), isFull: false }
const show = (items: Item[]) =>
  items.map((item) =>
    item.type === "rows"
      ? `${item.start}-${item.end}`
      : "count" in item
        ? `${item.type} ${item.count}`
        : item.type === "changes"
          ? item.changes.map(({ id }) => id).join("+")
          : item.type
  )

describe("what is drawn", () => {
  const file = fileFrom("......a......")

  test("unchanged lines are folded, but not next to a change", () => {
    expect(show(layOut(file, null, closed))).toEqual([
      "skipped 4",
      "a",
      "4-9",
      "skipped 4",
    ])
  })
  test("a fold opens alone, or all of them", () => {
    const [first] = layOut(file, null, closed)
    const open = new Set([(first as { key: string }).key])
    expect(show(layOut(file, null, { open, isFull: false }))).toEqual([
      "0-4",
      "a",
      "4-9",
      "skipped 4",
    ])
    expect(show(layOut(file, null, { ...closed, isFull: true }))).toEqual([
      "0-4",
      "a",
      "4-13",
    ])
  })
  test("three lines are not worth a fold", () => {
    expect(show(layOut(fileFrom("a.......b"), null, closed))).toEqual([
      "a",
      "0-6",
      "b",
      "6-9",
    ])
  })
  test("of a long deletion, the first lines are there", () => {
    expect(show(layOut(fileFrom("r".repeat(11)), null, closed))).toEqual([
      "r",
      "0-3",
      "rest 8",
    ])
  })
  test("of a long new file too", () => {
    const file = { ...fileFrom("a".repeat(13)), status: "new" as const }
    expect(show(layOut(file, null, closed))).toEqual(["0-8", "rest 5"])
  })
  test("what was reverted has its place, also at the end", () => {
    const file = fileFrom("........")
    expect(show(layOut(file, 6, closed))).toEqual([
      "skipped 4",
      "4-6",
      "done",
      "6-8",
    ])
    expect(show(layOut(file, 8, closed)).at(-1)).toBe("done")
  })
})

describe("cards", () => {
  const cards = (...file: Parameters<typeof fileFrom>) =>
    show(layOut(fileFrom(...file), null, { ...closed, isFull: true })).filter(
      (item) => /^[a-z+]+$/.test(item)
    )
  const minutes = (count: number) => ({
    start: count * 60_000,
    end: count * 60_000,
  })

  test("changes with nothing between them share one", () => {
    expect(cards("..arb..")).toEqual(["a+r+b"])
    // An empty line is nothing.
    expect(cards("..a b..")).toEqual(["a+b"])
    expect(cards("..a.b..")).toEqual(["a", "b"])
  })
  test("not if they are of other times", () => {
    expect(cards("ab", { b: minutes(29) })).toEqual(["a+b"])
    expect(cards("ab", { b: minutes(31) })).toEqual(["a", "b"])
    // Each is near the one before it, but not all are near each other.
    expect(cards("abc", { b: minutes(20), c: minutes(40) })).toEqual([
      "a+b",
      "c",
    ])
  })
  test("not if one has something of its own to say", () => {
    for (const kind of ["moved-here", "reflowed"] as const)
      expect(cards("abc", { b: { kind } })).toEqual(["a", "b", "c"])
  })
  test("a change in several places has one, at its first", () => {
    expect(cards("a..a..b")).toEqual(["a", "b"])
  })
  test("a file has those about itself first", () => {
    const file = {
      ...fileFrom("a.b"),
      id: "file",
    } as unknown as FileComparison
    const renamed = changeWith("name", { kind: "renamed" })
    const all = cardsIn({ ...file, changes: [renamed, ...file.changes] })
    expect(all.map((card) => card.map(({ id }) => id))).toEqual([
      ["name"],
      ["a"],
      ["b"],
    ])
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

test("a file is as it was once its only change is reverted", () => {
  const rows: DiffRow[] = [
    { ...rowsFrom(".")[0]!, pieces: [same("kept")] },
    {
      kind: "mixed",
      line: 2,
      lineBefore: 2,
      change: "a",
      pieces: [
        same("one "),
        { text: "old", state: "removed" },
        { text: "new", state: "added" },
      ],
    },
    {
      kind: "added",
      line: 3,
      lineBefore: null,
      change: "a",
      pieces: [{ text: "gone", state: "added" }],
    },
    {
      kind: "removed",
      line: null,
      lineBefore: 3,
      change: "a",
      pieces: [{ text: "back", state: "removed" }],
    },
  ]
  const file = {
    status: "changed",
    path: "new.tex",
    was: "old.tex",
    changes: [{}],
    before: "first",
    after: "second",
    rows,
  } as unknown as FileComparison
  const result = withoutChanges(file)
  expect(result).toMatchObject({
    status: "changed",
    path: "old.tex",
    was: null,
    changes: [],
    before: "first",
    after: "first",
  })
  expect(
    result.rows!.map(({ kind, line, lineBefore, change, pieces }) => [
      kind,
      line,
      lineBefore,
      change,
      textOf(pieces, "later"),
    ])
  ).toEqual([
    ["same", 1, 1, null, "kept"],
    ["same", 2, 2, null, "one old"],
    ["same", 3, 3, null, "back"],
  ])
  expect(withoutChanges({ ...file, status: "new" })).toMatchObject({
    status: "deleted",
    rows: null,
  })
  expect(withoutChanges({ ...file, rows: null }).status).toBe("changed")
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

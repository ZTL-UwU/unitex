import { expect, test } from "vitest"

import { caretPosition, markerRange } from "./ranges.ts"

/** What Monaco's model does, for the functions that are used. */
function model(text: string) {
  const lines = text.split("\n")
  const line = (n: number) => {
    const found = lines[n - 1]
    if (found === undefined) throw new Error("Illegal value for lineNumber")
    return found
  }
  return {
    getLineCount: () => lines.length,
    getLineContent: line,
    getLineMaxColumn: (n: number) => line(n).length + 1,
    getLineFirstNonWhitespaceColumn: (n: number) => line(n).search(/\S/) + 1,
    getLineLastNonWhitespaceColumn: (n: number) =>
      line(n).trim() ? line(n).trimEnd().length + 1 : 0,
    getWordAtPosition: ({
      lineNumber,
      column,
    }: {
      lineNumber: number
      column: number
    }) => {
      for (const m of line(lineNumber).matchAll(/\\?\w+/g)) {
        const startColumn = m.index + 1
        const endColumn = startColumn + m[0].length
        if (startColumn <= column && column <= endColumn) {
          return { word: m[0], startColumn, endColumn }
        }
      }
      return null
    },
  }
}

const text = model("  a \\salinty{} b  \n\n+ +\nlast")

test.each([
  ["only a line", { line: 1 }, [1, 3, 1, 17]],
  ["a blank line", { line: 2 }, [2, 1, 2, 1]],
  ["a column in a word", { line: 1, column: 7 }, [1, 5, 1, 13]],
  ["a column on a symbol", { line: 3, column: 1 }, [3, 1, 3, 2]],
  ["a column behind the last character", { line: 3, column: 4 }, [3, 3, 3, 4]],
  ["a column on a blank line", { line: 2, column: 5 }, [2, 1, 2, 1]],
  ["a column too far right", { line: 4, column: 99 }, [4, 1, 4, 5]],
  [
    "a whole range",
    { line: 1, column: 5, endLine: 3, endColumn: 2 },
    [1, 5, 3, 2],
  ],
  [
    "an end on the same line",
    { line: 1, column: 5, endColumn: 8 },
    [1, 5, 1, 8],
  ],
  ["an end without a column", { line: 1, column: 5, endLine: 3 }, [1, 5, 3, 4]],
  ["an end before the start", { line: 3, column: 1, endLine: 1 }, [3, 1, 3, 2]],
  [
    "an empty range",
    { line: 1, column: 7, endLine: 1, endColumn: 7 },
    [1, 5, 1, 13],
  ],
  ["a line that is gone", { line: 90 }, [4, 1, 4, 5]],
  ["an end that is gone", { line: 4, endLine: 90, endColumn: 9 }, [4, 1, 4, 5]],
])("%s", (_, range, expected) => {
  const r = markerRange(range, text)
  expect([
    r.startLineNumber,
    r.startColumn,
    r.endLineNumber,
    r.endColumn,
  ]).toEqual(expected)
})

test("an empty file takes any marker and caret", () => {
  const empty = model("")
  expect(markerRange({ line: 3, column: 4 }, empty)).toMatchObject({
    startLineNumber: 1,
    endColumn: 1,
  })
  expect(caretPosition({ line: 3, column: 4 }, empty)).toEqual({
    lineNumber: 1,
    column: 1,
  })
})

test("the caret goes to the start of the text, or as near as it can", () => {
  expect(caretPosition({ line: 1 }, text)).toEqual({ lineNumber: 1, column: 3 })
  expect(caretPosition({ line: 2 }, text)).toEqual({ lineNumber: 2, column: 1 })
  expect(caretPosition({ line: 99, column: 99 }, text)).toEqual({
    lineNumber: 4,
    column: 5,
  })
})

import type { DiagnosticRange, SourceLocation } from "@unitex/compiler-api"
import type { IPosition, IRange } from "monaco-editor/editor"

import type { TextModel } from "./types.ts"

/** The part of a model that these need. */
type Lines = Pick<
  TextModel,
  | "getLineCount"
  | "getLineContent"
  | "getLineMaxColumn"
  | "getLineFirstNonWhitespaceColumn"
  | "getLineLastNonWhitespaceColumn"
  | "getWordAtPosition"
>

const clamp = (value: number, max: number) => Math.min(Math.max(value, 1), max)

/**
 * Where to underline a problem. The text may have changed since the build, so
 * everything outside of it moves to the nearest place that exists.
 *
 * - Only a line: the whole line, without the space around it.
 * - No end: the word there, or else one character.
 */
export function markerRange(range: DiagnosticRange, model: Lines): IRange {
  const lineCount = model.getLineCount()
  const line = clamp(range.line, lineCount)
  const maxColumn = model.getLineMaxColumn(line)
  const on = (startColumn: number, endColumn: number, endLine = line) => ({
    startLineNumber: line,
    startColumn,
    endLineNumber: endLine,
    endColumn,
  })

  const start =
    range.column === undefined
      ? // 0 if the line is blank.
        model.getLineFirstNonWhitespaceColumn(line) || 1
      : clamp(range.column, maxColumn)

  const endLine = clamp(range.endLine ?? line, lineCount)
  if (range.endLine !== undefined || range.endColumn !== undefined) {
    const max = model.getLineMaxColumn(endLine)
    const end = clamp(range.endColumn ?? max, max)
    if (endLine > line || (endLine === line && end > start)) {
      return on(start, end, endLine)
    }
  }

  if (range.column === undefined) {
    return on(start, model.getLineLastNonWhitespaceColumn(line) || 1)
  }
  const word = model.getWordAtPosition({ lineNumber: line, column: start })
  if (word) return on(word.startColumn, word.endColumn)
  // Behind the last character, take that one.
  const at = start === maxColumn ? Math.max(1, start - 1) : start
  return on(at, Math.min(at + 1, maxColumn))
}

/** Where to put the caret. Without a column, at the start of the text. */
export function caretPosition(
  { line, column }: Pick<SourceLocation, "line" | "column">,
  model: Lines
): IPosition {
  const lineNumber = clamp(line, model.getLineCount())
  return {
    lineNumber,
    column: clamp(
      column ?? (model.getLineFirstNonWhitespaceColumn(lineNumber) || 1),
      model.getLineMaxColumn(lineNumber)
    ),
  }
}

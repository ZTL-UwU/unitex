import type { TextEdit, TextPlace } from "@unitex/editor/services"

import type { LspTextEdit, Position, Range } from "./lsp.ts"
import { Lines } from "./positions.ts"

/**
 * The text and the caret of a question. The editor counts lines and columns
 * from 1, the server from 0, and they disagree on what ends a line.
 */
export class Place {
  readonly text: string
  readonly line: number
  readonly column: number
  readonly lineText: string
  /** In the editor's lines. */
  readonly #start: number
  readonly #lines: Lines

  /** Reads the text now, before someone types on. */
  constructor({ line, column, lineText, text }: Omit<TextPlace, "path">) {
    this.text = text()
    this.line = line
    this.column = column
    this.lineText = lineText
    this.#lines = new Lines(this.text)
    let start = 0
    for (let i = 1; i < line; i++) start = this.text.indexOf("\n", start) + 1
    this.#start = start
  }

  /** The caret, for the server. */
  get position(): Position {
    return this.#lines.positionAt(this.#start + this.column - 1)
  }

  /** The caret, or the end of the string that it is in. */
  get behindString(): Position {
    let end = this.column - 1
    for (const { index, 0: string } of this.lineText.matchAll(strings)) {
      const stringEnd = index + string.length
      if (index < end && end < stringEnd) end = stringEnd
    }
    return this.#lines.positionAt(this.#start + end)
  }

  /** The columns of a range, or null if it leaves the line of the caret. */
  columnsOf({ start, end }: Range): [from: number, to: number] | null {
    const from = this.#lines.offsetAt(start) - this.#start + 1
    const to = this.#lines.offsetAt(end) - this.#start + 1
    return 1 <= from && from <= to && to <= this.lineText.length + 1
      ? [from, to]
      : null
  }

  editOf({ range, newText }: LspTextEdit): TextEdit {
    const [line, column] = this.#placeOf(range.start)
    const [endLine, endColumn] = this.#placeOf(range.end)
    return { line, column, endLine, endColumn, text: newText }
  }

  #placeOf(position: Position): [line: number, column: number] {
    const before = this.text
      .slice(0, this.#lines.offsetAt(position))
      .split("\n")
    return [before.length, before.at(-1)!.length + 1]
  }
}

const strings = /"(?:[^"\\]|\\.)*"/g

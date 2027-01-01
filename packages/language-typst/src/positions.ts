import type { LspTextEdit, Position } from "./lsp.ts"

/** What Typst takes for the end of a line. The editor knows only the first. */
const lineEnds = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g

/** Turns places in one text from offsets into lines and back. */
export class Lines {
  readonly text: string
  readonly #starts = [0]

  constructor(text: string) {
    this.text = text
    for (const { index, 0: end } of text.matchAll(lineEnds)) {
      this.#starts.push(index + end.length)
    }
  }

  positionAt(offset: number): Position {
    let low = 0
    let high = this.#starts.length
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (this.#starts[middle]! <= offset) low = middle
      else high = middle
    }
    return { line: low, character: offset - this.#starts[low]! }
  }

  offsetAt({ line, character }: Position): number {
    const start = this.#starts[line] ?? this.text.length
    return Math.min(start + character, this.text.length)
  }
}

/** The text after edits that do not overlap, in any order. */
export function withEdits(text: string, edits: readonly LspTextEdit[]): string {
  const lines = new Lines(text)
  return edits
    .map(({ range, newText }) => ({
      from: lines.offsetAt(range.start),
      to: lines.offsetAt(range.end),
      newText,
    }))
    .sort((a, b) => b.from - a.from)
    .reduce(
      (text, { from, to, newText }) =>
        text.slice(0, from) + newText + text.slice(to),
      text
    )
}

/** One replacement that turns a text into another. */
export interface Change {
  from: number
  to: number
  text: string
}

/** The smallest one, or null if they are equal. */
export function changeBetween(before: string, after: string): Change | null {
  if (before === after) return null
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (
    start < shorter &&
    before.charCodeAt(start) === after.charCodeAt(start)
  ) {
    start++
  }
  let end = 0
  while (
    end < shorter - start &&
    before.charCodeAt(before.length - 1 - end) ===
      after.charCodeAt(after.length - 1 - end)
  ) {
    end++
  }
  // Tinymist cannot point into an emoji, nor between the two of a `\r\n`.
  if (start > 0 && joins(before, after, start)) start--
  if (end > 0 && joins(before, after, before.length - end, after.length - end))
    end--
  return {
    from: start,
    to: before.length - end,
    text: after.slice(start, after.length - end),
  }
}

/** Whether one of the texts cannot be cut there. */
const joins = (
  before: string,
  after: string,
  inBefore: number,
  inAfter = inBefore
) => !canCut(before, inBefore) || !canCut(after, inAfter)

const canCut = (text: string, at: number) =>
  !/^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\r\n)$/.test(text.slice(at - 1, at + 1))

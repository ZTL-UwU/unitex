import type { DiagnosticRange } from "@unitex/compiler-api"

import type { EngineDiagnostic } from "./engine.ts"

/**
 * Where in its line each error is. The engine's diagnostics only have lines,
 * but the log quotes the line in two parts, broken where TeX stopped reading:
 *
 *     ! Undefined control sequence.
 *     l.4 Some text \undefined
 *                              and the rest.
 */
export function findPositions(
  diagnostics: readonly EngineDiagnostic[],
  log: readonly string[],
  /** The text of a line of the project, as the engine got it. */
  lineOf: (path: string, line: number) => string | null
): Map<EngineDiagnostic, DiagnosticRange> {
  const positions = new Map<EngineDiagnostic, DiagnosticRange>()
  const errors = diagnostics.filter(({ severity }) => severity === "error")
  const quotes = errors.length > 0 ? readQuotes(log) : []
  let next = 0
  for (const error of errors) {
    const { path, line } = error
    if (path === null || line === null) continue
    // Both lists are in the order of the errors, but either can have more.
    const index = quotes.findIndex(
      (quote, i) => i >= next && quote.line === line
    )
    if (index === -1) continue
    next = index + 1
    const text = lineOf(path, line)
    const position = text !== null && findPosition(quotes[index]!, text)
    if (position) positions.set(error, { line, ...position })
  }
  return positions
}

interface Quote {
  line: number
  before: string
  after: string
  /** The command at the end of the first quoted piece, perhaps of a macro. */
  command: string | null
}

const lastCommand = (text: string) =>
  /\\(?:[A-Za-z@]+|.)$/u.exec(text.trimEnd())?.[0] ?? null

function readQuotes(log: readonly string[]): Quote[] {
  const quotes: Quote[] = []
  for (let i = 0; i < log.length; i++) {
    if (!log[i]!.startsWith("! ")) continue
    let command: string | null = null
    // The pieces of the macros that TeX was in come first.
    for (let j = i + 1; j < Math.min(i + 40, log.length); j++) {
      const text = log[j]!
      if (text.startsWith("! ")) break
      command ??= lastCommand(text)
      const quote = /^l\.(\d+) (.*)$/su.exec(text)
      if (!quote) continue
      const after = Array.from(log[j + 1] ?? "")
        .slice(Array.from(text).length)
        .join("")
      quotes.push({
        line: Number(quote[1]),
        before: quote[2]!,
        after: after.replace(/(?:\\ETC\.|\.\.\.)$/, "").trimEnd(),
        command,
      })
      i = j
      break
    }
  }
  return quotes
}

function findPosition({ before, after, command }: Quote, text: string) {
  const seen = before.replace(/^\.\.\./, "").trimEnd()
  const ends: number[] = []
  if (seen === before.trimEnd()) {
    if (text.startsWith(seen)) ends.push(seen.length)
  } else if (seen) {
    for (
      let at = text.indexOf(seen);
      at !== -1;
      at = text.indexOf(seen, at + 1)
    ) {
      const end = at + seen.length
      if (text.slice(end).trimStart().startsWith(after.trimStart())) {
        ends.push(end)
      }
    }
  }
  // A long line can have the quoted part more than once.
  const [end] = ends
  if (end === undefined || ends.length > 1) return null

  if (command) {
    const stoppedAt = lastCommand(text.slice(0, end))
    const only = text.indexOf(command)
    const start =
      stoppedAt !== command && only !== -1 && only === text.lastIndexOf(command)
        ? only
        : stoppedAt
          ? end - stoppedAt.length
          : null
    if (start !== null) {
      const length = start === only ? command.length : end - start
      return { column: start + 1, endColumn: start + length + 1 }
    }
  }
  return { column: end + 1 }
}

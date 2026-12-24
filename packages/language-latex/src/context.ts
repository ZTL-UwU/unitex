import { takesVerbatim, verbatimLength } from "./scan-tex.ts"

/** Something open before the caret: `\cite[p. 5]{a, b`. */
export interface Argument {
  /** Without the backslash. Null if the braces belong to no command. */
  command: string | null
  isOption: boolean
  /** What stands before it, such as the name after `\begin`. */
  before: { isOption: boolean; text: string }[]
  /** Where its content starts in the text that was read. */
  start: number
}

export interface Context {
  /** From the outside to the inside. */
  open: Argument[]
  /** Where the command starts that is being typed, with its backslash. */
  command: number | null
  /** The command right before that one, as in `\newcommand\foo`. */
  previous: string | null
}

/**
 * What the end of `text` is in. Null in a comment or in `\verb`. The text
 * should start outside of everything, such as at the start of a paragraph.
 */
export function contextAt(text: string): Context | null {
  const open: Argument[] = []
  /** The command whose next argument can start here. */
  let last: { command: string; before: Argument["before"] } | null = null
  const token = /\\(?:([a-zA-Z@]+\*?)|[^]|$)|%|[{}[\]]|\s+|[^\\%{}[\]\s]+/g
  for (let match; (match = token.exec(text));) {
    const [found, name] = match
    const at = match.index
    const end = token.lastIndex
    const isLast = end === text.length
    if (name !== undefined || found === "\\") {
      if (isLast) return { open, command: at, previous: last?.command ?? null }
      const plain = name!.replace("*", "")
      if (takesVerbatim(plain)) {
        const length = verbatimLength(text.slice(end), plain)
        if (length === null) {
          // Still inside of it, unless nothing of it is there yet.
          if (/^\s*$/.test(text.slice(end))) return none(open)
          if (plain !== "href" && plain !== "url") return null
        } else {
          if (length === text.length - end && !text.endsWith("}")) return null
          token.lastIndex = end + length
        }
        last = null
        continue
      }
      last = { command: plain, before: [] }
    } else if (found === "%") {
      const lineEnd = text.indexOf("\n", at)
      if (lineEnd < 0) return null
      token.lastIndex = lineEnd
    } else if (found === "{" || found === "[") {
      open.push({
        command: last?.command ?? null,
        isOption: found === "[",
        before: last?.before ?? [],
        start: end,
      })
      last = null
    } else if (found === "}" || found === "]") {
      const top = open.at(-1)
      if (!top || top.isOption !== (found === "]")) {
        if (found === "}") {
          // A bracket that was never closed.
          const brace = open.findLastIndex(({ isOption }) => !isOption)
          if (brace >= 0) open.length = brace
        }
        last = null
        continue
      }
      open.pop()
      const { command, isOption, start } = top
      const before = [...top.before, { isOption, text: text.slice(start, at) }]
      last = command === null ? null : { command, before }
    } else if (/^\s/.test(found)) {
      if (/\n\s*\n/.test(found)) {
        // An argument that is still open here was forgotten.
        open.length = 0
        last = null
      }
    } else {
      last = null
    }
  }
  return none(open)
}

const none = (open: Argument[]): Context => ({
  open,
  command: null,
  previous: null,
})

/**
 * Whether the start of a line can belong to an argument that began in a line
 * before: keys and options, but not prose.
 */
export const mayContinue = (line: string) =>
  /^\s*(?:[^\s,\\{}%$]+\s*,\s*)*[^\s,\\{}%$]*$/.test(line)

/** The text from the start of the paragraph, or not far before the caret. */
export function paragraphBefore(text: string, offset: number): string {
  const near = text.slice(Math.max(0, offset - 3000), offset)
  let start = 0
  for (const match of near.matchAll(/\n[ \t]*\n/g)) {
    start = match.index + match[0].length
  }
  return near.slice(start)
}

/** Where a line starts. */
export function lineOffset(text: string, line: number): number {
  let at = 0
  for (let i = 1; i < line; i++) at = text.indexOf("\n", at) + 1
  return at
}

/** Whether a paragraph ends inside of `$`, `\(` or `\[`. */
export function endsInMaths(paragraph: string): boolean {
  let dollar = false
  let bracket = false
  for (const [sign] of paragraph.matchAll(/\\[^]|%[^\n]*|\$\$?/g)) {
    if (sign === "\\(" || sign === "\\[") bracket = true
    else if (sign === "\\)" || sign === "\\]") bracket = false
    else if (sign[0] === "$") dollar = !dollar
  }
  return dollar || bracket
}

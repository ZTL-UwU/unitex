import { codeEnvironments } from "./code-environments.ts"
import { loadTexFmt, type TexFmt } from "./tex-fmt.ts"

let loading: Promise<TexFmt> | null = null
const load = () =>
  loadTexFmt().catch((error: unknown) => {
    // Perhaps the connection comes back.
    loading = null
    throw error
  })

/**
 * Lines up LaTeX or BibTeX with tex-fmt, which loads with the first call. It
 * only changes white space, and the document stays the same. `definitions` are
 * texts that can define environments for code.
 */
export async function format(
  text: string,
  definitions: Iterable<string>
): Promise<string> {
  if (!/\S/.test(text)) return text
  const main = await (loading ??= load())
  const { rest, putBack } = setAside(text, codeEnvironments(definitions))
  // Long lines stay, because the editor wraps them, and a paragraph that is
  // broken anew is a change of everybody's lines.
  const { output } = main(hideSpaces(rest), "wrap = false\ntabsize = 2")
  return keepMeaning(text, putBack(showSpaces(output)))
}

/**
 * Puts a word in the place of each environment for code, because tex-fmt
 * changes tabs and empty lines there, and does not know all of them. It does
 * the same with lines that would take tex-fmt too long.
 */
function setAside(text: string, isCode: (name: string) => boolean) {
  const kept: string[] = []
  let mark = "unitex-code-"
  while (text.includes(mark)) mark += "-"
  const keep = (part: string) => `${mark}${kept.push(part) - 1}-`

  let rest = ""
  let done = 0
  const begin = /\\begin[ \t]*\{([^{}\n]+)\}/g
  for (let match; (match = begin.exec(text));) {
    const name = match[1]!
    if (!isCode(name)) continue
    const lineStart = text.lastIndexOf("\n", match.index) + 1
    const before = text.slice(Math.max(lineStart, done), match.index)
    const hidden = hiddenBehind(before)
    if (hidden === "comment") {
      const lineEnd = text.indexOf("\n", match.index)
      if (lineEnd < 0) break
      begin.lastIndex = lineEnd
    }
    if (hidden) continue
    const close = `\\end{${name}}`
    const end = text.indexOf(close, begin.lastIndex)
    if (end < 0) continue
    // With its indent, which tex-fmt does not change either.
    const isFirst = done <= lineStart && !/\S/.test(before)
    const from = isFirst ? lineStart : match.index
    rest += text.slice(done, from)
    done = begin.lastIndex = end + close.length
    rest += keep(text.slice(from, done))
  }
  rest += text.slice(done)
  rest = rest.replace(/.{1000,}/g, (line) => (isSlow(line) ? keep(line) : line))

  const places = new RegExp(`(?:^[ \\t]*)?${mark}(\\d+)-`, "gm")
  const putBack = (text: string): string =>
    // A slow line can have code in it.
    text.replace(places, (_, index: string) => putBack(kept[Number(index)]!))
  return { rest, putBack }
}

/** Whether LaTeX does not see what follows on the line: in a text about it. */
function hiddenBehind(line: string): "comment" | "verb" | null {
  const parts =
    /\\(?:[vV]erb|lstinline)(?![a-zA-Z])\*?([^\s{[]).*?(\1|$)|\\(?:.|$)|%/g
  for (const [part, delimiter, end] of line.matchAll(parts)) {
    if (part === "%") return "comment"
    if (part === "\\" || (delimiter && !end)) return "verb"
  }
  return null
}

/**
 * tex-fmt splits lines at these, and each time reads all of the line again.
 * Only programs write such lines: 3 kB with nothing else, for example.
 */
function isSlow(line: string): boolean {
  const splits = line.match(
    /\\(?:begin|end|item|(?:sub)*(?:section|paragraph)|chapter|part)/g
  )
  return (splits?.length ?? 0) * line.length > 1_000_000
}

/**
 * tex-fmt also removes other spaces from the ends of lines, such as the wide
 * ones that Chinese paragraphs can start with. LaTeX prints those.
 */
const printedSpace =
  /[\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g
/** Characters that nobody uses, in the same order. */
const disguise = 0xf0000
const hideSpaces = (text: string) =>
  text.replace(printedSpace, (space) =>
    String.fromCodePoint(disguise + space.charCodeAt(0))
  )
const showSpaces = (text: string) =>
  text.replace(/[\u{f0085}-\u{f3000}]/gu, (hidden) => {
    const space = String.fromCodePoint(hidden.codePointAt(0)! - disguise)
    return space.search(printedSpace) < 0 ? hidden : space
  })

/**
 * The new text, with white space only where the old one has some. LaTeX prints
 * the line break that tex-fmt adds in `a\begin{tabular}` as a space.
 */
function keepMeaning(before: string, after: string): string {
  const old = before.match(words) ?? []
  let result = ""
  let word = 0
  /** How much of that word is there. The new text can have it in parts. */
  let used = 0
  let gapStart = 0
  for (const { index, 0: part } of after.matchAll(words)) {
    if (!old[word]?.startsWith(part, used)) break
    if (used === 0) result += after.slice(gapStart, index)
    result += part
    gapStart = index + part.length
    used += part.length
    if (used < old[word]!.length) continue
    word++
    used = 0
  }
  if (word < old.length || after.slice(gapStart).search(words) >= 0) {
    throw new Error("tex-fmt changed more than white space")
  }
  return result + after.slice(gapStart)
}

/** Without the spaces that LaTeX prints. */
const words = /[^ \t\n\v\f\r]+/g

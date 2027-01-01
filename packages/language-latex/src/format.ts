import { isVerbatim } from "./scan-tex.ts"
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
  const own = new Set([...definitions].flatMap(codeEnvironments))
  const isCode = (name: string) =>
    isVerbatim(name) || keepsSpaces.test(name) || own.has(name)
  const { rest, names, putBack } = setAside(text, isCode)
  const { output } = main(
    hideSpaces(rest),
    // Long lines stay, because the editor wraps them, and a paragraph that is
    // broken anew is a change of everybody's lines.
    `wrap = false\ntabsize = 2\nverbatims = ${JSON.stringify(names)}`
  )
  return keepMeaning(text, putBack(showSpaces(output)))
}

/** Beside those of `isVerbatim`: LaTeX reads these, but every space counts. */
const keepsSpaces =
  /^(?:alltt|tcblisting|tcboutputlisting|python|py[a-z]+|sage[a-z]+|code|spec|gnuplot|dot2tex)\*?$/

const definition =
  /\\(lstnewenvironment|newtcblisting|(?:New|Declare)TCBListing|DefineVerbatimEnvironment|newminted)\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/g

/** The names of environments for code that this text defines. */
const codeEnvironments = (text: string): string[] =>
  Array.from(text.matchAll(definition), ([, command, option, name]) =>
    command === "newminted" ? (option ?? `${name}code`) : name!
  )

/**
 * Takes the insides of environments for code out of the text. tex-fmt leaves
 * their indents alone, but not their tabs and empty lines.
 */
function setAside(text: string, isCode: (name: string) => boolean) {
  const kept: string[] = []
  const names = new Set<string>()
  let mark = "unitex-code-"
  while (text.includes(mark)) mark += "-"
  let rest = ""
  let done = 0
  const begin = /\\begin\{([^{}\n]+)\}/g
  for (let match; (match = begin.exec(text));) {
    const name = match[1]!
    const lineStart = text.lastIndexOf("\n", match.index) + 1
    // A comment, or a text about LaTeX.
    const isHidden = /(?:^|[^\\])(?:\\\\)*%|\\verb/.test(
      text.slice(lineStart, match.index)
    )
    if (isHidden || !isCode(name)) continue
    const end = text.indexOf(`\\end{${name}}`, begin.lastIndex)
    if (end < 0) continue
    names.add(name)
    const from = text.indexOf("\n", begin.lastIndex) + 1
    const to = text.lastIndexOf("\n", end) + 1
    begin.lastIndex = end
    if (from === 0 || from >= to) continue
    rest += `${text.slice(done, from)}${mark}${kept.length}\n`
    kept.push(text.slice(from, to))
    done = to
  }
  const places = new RegExp(`^[ \\t]*${mark}(\\d+)\\n`, "gm")
  return {
    rest: rest + text.slice(done),
    names: [...names],
    putBack: (text: string) =>
      text.replace(places, (_, index: string) => kept[Number(index)]!),
  }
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

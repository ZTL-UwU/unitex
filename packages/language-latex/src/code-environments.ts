import { isVerbatim } from "./scan-tex.ts"

/**
 * Beside those of `isVerbatim`: LaTeX reads some of these, but every space
 * counts. The names are those of packages and of Sweave and Julia.
 */
const keepsSpaces =
  /^(?:alltt|listing|listingcont|boxedverbatim|SaveVerbatim|VerbatimOut|verbatimwrite|tcblisting|tcboutputlisting|tcbwritetemp|python|py[a-z]+|sage[a-z]+|code|spec|gnuplot|dot2tex|asydef|jlcode|jlconsole|S(?:in|out)put|Scode|Code(?:In|Out)put)\*?$/

const definition =
  /\\(?:(newminted)|((?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment)|lstnewenvironment|(?:re)?newtcblisting|(?:New|Renew|Provide|Declare)TCBListing|(?:Define|Custom|Recustom)VerbatimEnvironment)(?![a-zA-Z])\*?/g

/** What the start of an environment for code has, such as `\verbatim`. */
const startsCode =
  /\\(?:[BLV]?[Vv]erbatim|lstlisting|minted|alltt|VerbatimEnvironment|verbatim@[a-zA-Z@]*|obeyspaces|obeylines)(?![a-zA-Z])|\\begin\s*\{(?:alltt|tcblisting|VerbatimOut|verbatimwrite)\*?\}/

/** Nobody writes longer ones, and an open brace should not cost much. */
const longestArgument = 5000

/** The argument in braces or brackets there, and where it ends. */
function argument(text: string, from: number, open: "{" | "[") {
  let at = from
  while (/\s/.test(text[at] ?? "")) at++
  if (text[at] !== open) return null
  const start = at + 1
  const last = Math.min(text.length, start + longestArgument)
  let depth = 0
  for (at = start; at < last; at++) {
    const char = text[at]
    if (char === "\\") at++
    else if (depth === 0 && char === (open === "{" ? "}" : "]")) {
      return { content: text.slice(start, at), end: at + 1 }
    } else if (char === "{") depth++
    else if (char === "}") depth--
  }
  return null
}

/** The names of environments for code that this text defines. */
function definedIn(text: string): string[] {
  const names: string[] = []
  for (const match of text.matchAll(definition)) {
    const [whole, minted, general] = match
    let end = match.index + whole.length
    const option = argument(text, end, "[")
    const first = argument(text, option?.end ?? end, "{")
    if (!first) continue
    const name = first.content.trim()
    if (minted) {
      names.push(option?.content.trim() || `${name}code`)
      continue
    }
    if (general) {
      end = first.end
      for (let more; (more = argument(text, end, "["));) end = more.end
      let start = argument(text, end, "{")
      // The first one says which arguments the environment takes.
      if (start && general.endsWith("DocumentEnvironment")) {
        start = argument(text, start.end, "{")
      }
      if (!start || !startsCode.test(start.content)) continue
    }
    names.push(name)
  }
  return names
}

/**
 * Tells environments in which every space counts. `definitions` are texts that
 * can define more of them.
 */
export function codeEnvironments(
  definitions: Iterable<string>
): (name: string) => boolean {
  const own = new Set([...definitions].flatMap(definedIn))
  return (name) =>
    isVerbatim(name) ||
    keepsSpaces.test(name) ||
    own.has(name) ||
    own.has(name.replace(/\*$/, ""))
}

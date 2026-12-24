/**
 * Finds what matters in the text of a `.tex`, `.sty` or `.cls` file. It reads
 * the text as an editor has to: half typed, and without running any of it.
 */

/** Places are offsets from the start of the block they are found in. */
export type TexFact =
  | { type: "section"; at: number; title: string }
  | { type: "begin" | "end"; at: number; until: number; name: string }
  /** Until infinity if it has no end. Then it hides nothing that follows. */
  | { type: "verbatim"; at: number; until: number }
  | { type: "caption"; at: number; text: string }
  | { type: "label"; at: number; name: string }
  | { type: "reference" | "citation"; at: number; keys: string[] }
  | { type: "entry"; at: number; key: string; text: string }
  | { type: "file"; at: number; command: string; path: string }
  | { type: "folders"; at: number; paths: string[] }
  | { type: "package" | "class"; at: number; names: string[] }
  | { type: "color" | "term"; at: number; name: string; text: string }
  | ({ type: "command" } & Definition)
  | ({ type: "environment" } & Definition)

export interface Definition {
  at: number
  /** Without the backslash. */
  name: string
  /** Such as `[]{}`. */
  args: string
  /** The line that defines it, shortened. */
  source: string
}

export interface TexBlock {
  length: number
  facts: TexFact[]
  /** Whether later text can change what this block means. */
  isOpen: boolean
}

/** No fact depends on more than this many characters behind its block. */
export const lookAhead = 4000
const blockSize = 4000

const verbatim =
  /^(?:[BLV]?[Vv]erbatim\*?|lstlisting|minted|comment|filecontents\*?|luacode\*?|asy|pycode)$/
export const isVerbatim = (name: string) => verbatim.test(name)

export const isCitation = (name: string) =>
  /^(?:[a-zA-Z]*cite(?:[pt]|al[pt]|author|year|yearpar|title|date|url|num|s|text|field)?s?|nocite|bibentry)$/i.test(
    name
  ) && !/^(?:defcite|set|Declare|new|renew)/.test(name)
export const isReference = (name: string) =>
  /^(?:(?:page|eq|auto|name|full|sub|title|label[cC]|[cC]|[cC]page|[vV]|vpage|[zZ]|[zZ]c|T|A|f|F)?ref|[cC](?:page)?refrange|labelcpageref)$/.test(
    name
  )

const files = new Set([
  "input",
  "include",
  "subfile",
  "subfileinclude",
  "includegraphics",
  "includesvg",
  "includepdf",
  "bibliography",
  "addbibresource",
  "lstinputlisting",
  "verbatiminput",
  "VerbatimInput",
])
const sections =
  /^(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|frametitle)$/
const definesCommand =
  /^(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:re)?newrobustcmd|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand)$/
const definesEnvironment =
  /^(?:(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment|newtheorem|declaretheorem|newtcolorbox|newtcbtheorem|lstnewenvironment|NewEnviron)$/

/**
 * The braces or brackets at `at`, or after space there. Null if they do not end
 * before `limit` or, unless `isLong`, in the same paragraph.
 */
function readGroup(
  text: string,
  at: number,
  open: "{" | "[",
  limit: number,
  isLong: boolean
): { end: number; content: string } | null {
  let start = at
  let lines = 0
  for (; ; start++) {
    const char = text[start]
    if (char === "\n" && ++lines > 1) return null
    if (char !== " " && char !== "\t" && char !== "\n") break
  }
  if (text[start] !== open) return null
  const close = open === "{" ? "}" : "]"
  const last = Math.min(text.length, limit)
  let depth = 0
  for (let i = start + 1; i < last; i++) {
    const char = text[i]
    if (char === "\\") i++
    else if (char === "%") {
      const end = text.indexOf("\n", i)
      if (end < 0) return null
      i = end
    } else if (char === "\n" && !isLong) {
      let next = i + 1
      while (text[next] === " " || text[next] === "\t") next++
      if (text[next] === "\n") return null
    } else if (depth === 0 && char === close) {
      return { end: i + 1, content: text.slice(start + 1, i) }
    } else if (char === "{") depth++
    else if (char === "}" && --depth < 0) return null
  }
  return null
}

const list = (text: string) =>
  text
    .split(",")
    .map((part) => part.replace(/%.*/g, "").trim())
    .filter((part) => part !== "" && !/[\\#{}]/.test(part))

/** Not a name that LaTeX would read as it is, or one still being typed. */
const isNoName = (name: string) => name === "" || /[\\#{}\n]/.test(name)

/** The value of `label` in `label=fig:a, caption={A, b}`. */
const option = (options: string, key: string) =>
  new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*(?:\\{([^{}]*)\\}|([^,]*))`)
    .exec(options)
    ?.slice(1)
    .find((value) => value !== undefined)
    ?.trim()

/** `O{x} m s` as `[]{}`, without the star. */
const argsOfSpec = (spec: string) =>
  Array.from(
    spec.replace(/\{[^{}]*\}/g, "").matchAll(/[a-zA-Z]/g),
    ([letter]) =>
      /[oOdD]/.test(letter) ? "[]" : /[mvr]/.test(letter) ? "{}" : ""
  ).join("")

const argsOfCount = (count: string | undefined, hasDefault: boolean) => {
  const all = Math.min(9, Number(count) || 0)
  return hasDefault && all > 0 ? "[]" + "{}".repeat(all - 1) : "{}".repeat(all)
}

/**
 * Reads blocks from `from` on. Each starts at the start of a line, outside of
 * everything, so that after an edit only some have to be read again. `isKnown`
 * says that what starts here has been read before, which ends the work.
 */
export function scanTex(
  text: string,
  from = 0,
  isKnown?: (at: number) => boolean
): TexBlock[] {
  const blocks: TexBlock[] = []
  let start = from
  let facts: TexFact[] = []
  let isOpen = false
  /** How far the present command may look. */
  let reach = 0
  const group = (at: number, open: "{" | "[" = "{", isLong = false) =>
    readGroup(text, at, open, reach, isLong)
  const finish = (end: number) => {
    if (end > start) blocks.push({ length: end - start, facts, isOpen })
    start = end
    facts = []
    isOpen = false
  }

  const token = /\\(?:([a-zA-Z@]+)(\*?)|[^]|$)|%[^\n]*|\n/g
  token.lastIndex = from
  for (let match; (match = token.exec(text));) {
    const at = match.index
    const end = token.lastIndex
    if (match[0] === "\n") {
      if (isKnown?.(end)) {
        finish(end)
        return blocks
      }
      if (end - start >= blockSize) finish(end)
      continue
    }
    const name = match[1]
    if (name !== undefined) {
      const next = command(name, at, end)
      if (next !== undefined) token.lastIndex = next
    }
  }
  finish(text.length)
  return blocks

  /** Adds what it says, and returns where to go on if not right behind it. */
  function command(name: string, at: number, end: number): number | undefined {
    const place = at - start
    reach = at + lookAhead
    const first = () => group(end)
    const afterOptions = () => {
      let next = end
      for (let i = 0; i < 4; i++) {
        const options = group(next, "[")
        if (!options) break
        next = options.end
      }
      return group(next)
    }

    switch (name) {
      case "begin": {
        const found = first()
        if (!found) return
        const { content: name, end: until } = found
        if (isNoName(name)) return
        const fact = { at: place, until: until - start, name }
        facts.push({ type: "begin", ...fact })
        const options = group(until, "[")?.content ?? ""
        const label = options.includes("label") && option(options, "label")
        if (label && !isNoName(label)) {
          const caption = option(options, "caption")
          if (caption) facts.push({ type: "caption", at: place, text: caption })
          facts.push({ type: "label", at: place, name: label })
        }
        if (!isVerbatim(name)) return until
        const close = text.indexOf(`\\end{${name}}`, until)
        if (close < 0) {
          isOpen = true
          facts.push({ type: "verbatim", at: until - start, until: Infinity })
          return until
        }
        facts.push({
          type: "verbatim",
          at: until - start,
          until: close - start,
        })
        return close
      }
      case "end": {
        const found = first()
        if (!found || isNoName(found.content)) return
        facts.push({
          type: "end",
          at: place,
          until: found.end - start,
          name: found.content,
        })
        return found.end
      }
      case "hyperref": {
        const keys = list(group(end, "[")?.content ?? "")
        if (keys.length > 0) facts.push({ type: "reference", at: place, keys })
        return
      }
      case "verb":
      case "lstinline":
      case "mintinline":
      case "url":
      case "path":
      case "href": {
        const length = verbatimLength(text.slice(end, reach), name)
        return length === null ? undefined : end + length
      }
      case "label": {
        const found = first()
        if (!found || isNoName(found.content)) return
        facts.push({ type: "label", at: place, name: found.content.trim() })
        return found.end
      }
      case "caption":
      case "subcaption":
      case "captionof": {
        const found =
          name === "captionof" ? group(first()?.end ?? end) : afterOptions()
        if (found) {
          facts.push({ type: "caption", at: place, text: found.content })
        }
        return
      }
      case "bibitem": {
        const found = afterOptions()
        if (!found) return
        const rest = text.slice(found.end, found.end + 600)
        facts.push({
          type: "entry",
          at: place,
          key: found.content.trim(),
          text: rest.split(/\\bibitem|\\end\{|\n\s*\n/, 1)[0]!,
        })
        return found.end
      }
      case "usepackage":
      case "RequirePackage":
      case "documentclass":
      case "LoadClass": {
        const found = afterOptions()
        if (!found) return
        const isClass = name === "documentclass" || name === "LoadClass"
        facts.push({
          type: isClass ? "class" : "package",
          at: place,
          names: list(found.content),
        })
        return found.end
      }
      case "graphicspath": {
        const found = first()
        if (!found) return
        const paths = [...found.content.matchAll(/\{([^{}]*)\}/g)]
        facts.push({
          type: "folders",
          at: place,
          paths: paths.map((p) => p[1]!),
        })
        return found.end
      }
      case "definecolor":
      case "colorlet": {
        const color = first()
        if (!color || isNoName(color.content)) return
        const model = group(color.end)
        const value = model && group(model.end)
        facts.push({
          type: "color",
          at: place,
          name: color.content,
          text: [model?.content, value?.content].filter(Boolean).join(" "),
        })
        return color.end
      }
      case "newacronym":
      case "newglossaryentry": {
        const key = afterOptions()
        if (!key || isNoName(key.content)) return
        const short = group(key.end)
        const long = short && group(short.end)
        const meaning =
          name === "newacronym"
            ? long?.content
            : short && (option(short.content, "name") ?? "")
        facts.push({
          type: "term",
          at: place,
          name: key.content,
          text: meaning ?? "",
        })
        return key.end
      }
    }

    if (definesCommand.test(name)) return defineCommand(at, end)
    if (definesEnvironment.test(name)) return defineEnvironment(name, at, end)
    if (/^[gex]?def$|^(?:New|Renew|Provide|Declare)?let$/.test(name)) {
      const found = /\s*\\([a-zA-Z@]+)\s*((?:#\d)*)/y
      found.lastIndex = end
      const match = found.exec(text)
      if (!match) return
      const args = "{}".repeat(match[2]!.length / 2)
      define("command", match[1]!, args, at)
      return skipBody(found.lastIndex)
    }
    if (/^DeclareMathOperator$|^DeclarePairedDelimiter/.test(name)) {
      const found = nameOfCommand(end)
      if (!found) return
      const isPair = name !== "DeclareMathOperator"
      const count = isPair && group(found.end, "[")
      const args = isPair ? argsOfCount(count ? count.content : "1", false) : ""
      define("command", found.name, args, at)
      return found.end
    }
    if (
      /^(?:newlength|newsavebox|DeclareSIUnit|newcount|newdimen)$/.test(name)
    ) {
      const found = nameOfCommand(end)
      if (!found) return
      define("command", found.name, "", at)
      return found.end
    }
    if (name === "newif") {
      const found = nameOfCommand(end)
      if (!found?.name.startsWith("if")) return
      const flag = found.name.slice(2)
      for (const each of [found.name, `${flag}true`, `${flag}false`]) {
        define("command", each, "", at)
      }
      return found.end
    }
    if (sections.test(name)) {
      const found = afterOptions()
      if (found) {
        facts.push({ type: "section", at: place, title: found.content })
      }
      // The title can have a label in it.
      return
    }
    const isCite = isCitation(name)
    if (isCite || isReference(name)) {
      const found = afterOptions()
      if (!found) return
      const more = name.endsWith("range") ? group(found.end) : null
      const keys = list(
        more ? `${found.content},${more.content}` : found.content
      )
      const type = isCite ? "citation" : "reference"
      if (keys.length > 0) facts.push({ type, at: place, keys })
      return found.end
    }
    if (files.has(name)) {
      const found = afterOptions()
      if (!found) return
      for (const path of name === "bibliography"
        ? list(found.content)
        : [found.content.trim()]) {
        if (!isNoName(path)) {
          facts.push({ type: "file", at: place, command: name, path })
        }
      }
      return found.end
    }
    return
  }

  function define(
    type: "command" | "environment",
    name: string,
    args: string,
    at: number
  ) {
    const lineEnd = text.indexOf("\n", at)
    const end = Math.min(lineEnd < 0 ? text.length : lineEnd, at + 160)
    const source = text.slice(at, end)
    facts.push({ type, at: at - start, name, args, source })
  }

  /** `{\name}` or `\name`. */
  function nameOfCommand(at: number) {
    const pattern = /\s*(?:\{\s*\\([a-zA-Z@]+)\s*\}|\\([a-zA-Z@]+))/y
    pattern.lastIndex = at
    const match = pattern.exec(text)
    return match && { name: (match[1] ?? match[2])!, end: pattern.lastIndex }
  }

  function defineCommand(at: number, end: number) {
    const found = nameOfCommand(end)
    if (!found) return
    const spec = group(found.end)
    const count = group(found.end, "[")
    const initial = count && group(count.end, "[")
    const isDocument = text.slice(at, end).includes("Document")
    const args = isDocument
      ? argsOfSpec(spec?.content ?? "")
      : argsOfCount(count?.content, initial !== null)
    define("command", found.name, args, at)
    const before = isDocument ? spec : (initial ?? count)
    return skipBody(before?.end ?? found.end)
  }

  function defineEnvironment(command: string, at: number, end: number) {
    const options = group(end, "[")
    const found = group(options?.end ?? end)
    if (!found || isNoName(found.content)) return
    if (command.endsWith("theorem")) {
      define("environment", found.content, "", at)
      return found.end
    }
    const spec = command.includes("Document") ? group(found.end) : null
    const count = group(found.end, "[")
    const initial = count && group(count.end, "[")
    const args = spec
      ? argsOfSpec(spec.content)
      : argsOfCount(count?.content, initial !== null)
    const next = (spec ?? initial ?? count ?? found).end
    define("environment", found.content, args, at)
    // One to begin and one to end it.
    return skipBody(skipBody(next))
  }

  /** What a definition contains happens elsewhere, if at all. */
  function skipBody(at: number): number {
    return group(at, "{", true)?.end ?? at
  }
}

/**
 * How long what belongs to `\verb` and the like is, such as `|x|`. `text`
 * starts right behind the command. Null if it does not end in the same line.
 */
export function verbatimLength(text: string, name: string): number | null {
  let start = 0
  if (name === "lstinline" || name === "mintinline") {
    if (text[0] === "[") start = text.indexOf("]") + 1
    if (name === "mintinline") start = text.indexOf("}", start) + 1
  }
  const line = text.slice(start).split("\n", 1)[0]!
  const sign = line[0]
  if (!sign) return null
  if (sign === "{") {
    let depth = 0
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\") i++
      else if (line[i] === "{") depth++
      else if (line[i] === "}" && --depth === 0) return start + i + 1
    }
    return null
  }
  if (/[\s\w\\*]/.test(sign)) return null
  const close = line.indexOf(sign, 1)
  return close < 0 ? null : start + close + 1
}

/** Commands whose argument can have a `%` or a `\` that means itself. */
export const takesVerbatim = (name: string) =>
  /^(?:verb|lstinline|mintinline|url|path|href)$/.test(name)

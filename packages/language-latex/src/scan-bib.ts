import { plainText } from "./plain-text.ts"

/** An entry of a `.bib` file, or a `\bibitem`. */
export interface BibEntry {
  key: string
  /** Where its key is in the file. */
  at: number
  /** Such as `article`, in small letters. */
  kind: string
  /** By name in small letters, as LaTeX. */
  fields(): ReadonlyMap<string, string>
}

/**
 * Every entry starts at the start of a line, even if the one before has not
 * been closed. That is not all that BibTeX allows, but it keeps one that is
 * half typed from hiding the others.
 */
export function scanBib(text: string): BibEntry[] {
  const starts = [
    ...text.matchAll(
      /^[ \t]*@[ \t]*([a-zA-Z]+)\s*[{(][ \t]*([^\s,{}()=%#\\"]*)/gm
    ),
  ]
  return starts.flatMap((start, i) => {
    const kind = start[1]!.toLowerCase()
    const key = start[2]!
    if (!key || /^(?:string|comment|preamble)$/.test(kind)) return []
    const from = start.index + start[0].length
    const until = starts[i + 1]?.index ?? text.length
    let fields: ReadonlyMap<string, string> | undefined
    return {
      key,
      at: from - key.length,
      kind,
      fields: () => (fields ??= readFields(text.slice(from, until))),
    }
  })
}

/** The fields of an entry, from behind its key. */
export function readFields(text: string): Map<string, string> {
  const fields = new Map<string, string>()
  const name = /[\s,]*([a-zA-Z][\w-]*)\s*=\s*/y
  for (let at = 0; ;) {
    name.lastIndex = at
    const match = name.exec(text)
    if (!match) return fields
    let value = ""
    at = name.lastIndex
    for (;;) {
      const end = valueEnd(text, at)
      if (end === at) break
      const part = text.slice(at, end)
      value += /^["{]/.test(part) ? part.slice(1, -1) : part
      at = end
      const join = /\s*#\s*/y
      join.lastIndex = at
      if (!join.test(text)) break
      at = join.lastIndex
    }
    if (!fields.has(match[1]!.toLowerCase())) {
      fields.set(match[1]!.toLowerCase(), value)
    }
  }
}

/** Where the value at `at` ends. At `at` if there is none, or no end. */
function valueEnd(text: string, at: number): number {
  const sign = text[at]
  if (sign !== "{" && sign !== '"') {
    return at + /^[^\s,#{}"]*/.exec(text.slice(at, at + 200))![0].length
  }
  let depth = 0
  for (let i = at; i < text.length; i++) {
    const char = text[i]
    if (char === "\\") i++
    else if (char === "{") depth++
    else if (char === "}") {
      depth--
      if (depth === 0 && sign === "{") return i + 1
      if (depth < 0) return at
    } else if (char === '"' && depth === 0 && i > at) return i + 1
  }
  return at
}

export interface BibSummary {
  /** Such as `Knuth and Plass 1981`. */
  short: string
  authors: string
  title: string
  year: string
  /** Where it appeared. */
  source: string
}

/** By `fields`, which stays the same as long as the text of the entry does. */
const summaries = new WeakMap<BibEntry["fields"], BibSummary>()

export function summarize(entry: BibEntry): BibSummary {
  const known = summaries.get(entry.fields)
  if (known) return known
  const summary = readSummary(entry)
  summaries.set(entry.fields, summary)
  return summary
}

function readSummary(entry: BibEntry): BibSummary {
  const fields = entry.fields()
  const get = (...names: string[]) =>
    plainText(names.map((name) => fields.get(name)).find(Boolean) ?? "")
  const people = splitNames(fields.get("author") ?? fields.get("editor") ?? "")
  const year =
    get("year") || (/\d{4}/.exec(fields.get("date") ?? "")?.[0] ?? "")
  const names = people.map(familyName)
  const [first = "", second] = names
  const who =
    names.length > 2 || second === "others"
      ? `${first} et al.`
      : [first, second].filter(Boolean).join(" and ")
  return {
    short: [who, year].filter(Boolean).join(" "),
    authors: people
      .map((name) => (name === "others" ? "et al." : plainText(name)))
      .join("; "),
    title: get("title", "text"),
    year,
    source: get(
      "journal",
      "journaltitle",
      "booktitle",
      "publisher",
      "school",
      "institution",
      "howpublished"
    ),
  }
}

/** At each ` and ` that is not in braces. */
function splitNames(names: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (const match of names.matchAll(/[{}]|\sand\s/g)) {
    if (match[0] === "{") depth++
    else if (match[0] === "}") depth--
    else if (depth === 0) {
      parts.push(names.slice(start, match.index))
      start = match.index + match[0].length
    }
  }
  return [...parts, names.slice(start)]
    .map((name) => name.trim())
    .filter(Boolean)
}

function familyName(name: string): string {
  // `{World Health Organization}` is one name, and `{\"O}zil` is not.
  if (/^\{[^{}]*\}$/.test(name) || name === "others") return plainText(name)
  const comma = name.indexOf(",")
  if (comma > 0) return plainText(name.slice(0, comma))
  const words = plainText(name).split(" ")
  const particle = words.findIndex((word, i) => i > 0 && /^\p{Ll}/u.test(word))
  return words.slice(particle > 0 ? particle : -1).join(" ")
}

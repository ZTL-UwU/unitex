import type {
  Completion,
  Completions,
  Explanation,
  TextPlace,
} from "@unitex/editor/services"

import { missingEntries } from "./complete.ts"
import { lineOffset } from "./context.ts"
import { entryTypes, fields } from "./data/bibliography.ts"
import { escapeMarkdown, shorten } from "./plain-text.ts"
import type { ProjectIndex } from "./project-index.ts"
import { readFields } from "./scan-bib.ts"
import type { ServerCompletions } from "./server.ts"

const order = (i: number) => String(i).padStart(5, "0")

export function completeBibtex(
  { path, line, column, lineText, text }: TextPlace,
  index: ProjectIndex,
  more: ServerCompletions | null = null
): Completions | null {
  const before = lineText.slice(0, column - 1)
  const after = lineText.slice(column - 1)

  const type = /^\s*@(\w*)$/.exec(before)
  if (type) {
    const rest = /^\w*/.exec(after)![0]
    const hasBrace = /^\s*[{(]/.test(after.slice(rest.length))
    return {
      from: column - type[1]!.length - 1,
      to: column + rest.length,
      items: [...entryTypes, ...othersOf(more, entryTypes)].map(
        ([name, about, usual = "author title year"], i) => ({
          label: `@${name}`,
          kind: "type",
          hint: shorten(about.split(".")[0]!, 60),
          documentation: escapeMarkdown(about),
          sort: order(i),
          ...(hasBrace
            ? {}
            : { insert: entrySnippet(name, usual), isSnippet: true }),
        })
      ),
    }
  }

  const key = /^\s*@\w+\s*[{(]\s*([^\s,{}()=]*)$/.exec(before)
  if (key) {
    index.update({ path, text: text() })
    const items = missingEntries(index)
    if (items.length === 0) return null
    const rest = /^[^\s,{}()=]*/.exec(after)![0]
    const typed = key[1]!.length
    return { from: column - typed, to: column + rest.length, items }
  }

  const name = /(?:^\s*|[,{(]\s*)([a-zA-Z]*)$/.exec(before)
  if (!name) return null
  const all = text()
  const offset = lineOffset(all, line) + column - 1
  const typed = name[1]!
  const entry = entryAround(all, offset)
  if (
    !entry ||
    !/,\s*$/.test(entry.before.slice(0, -typed.length || undefined))
  ) {
    return null
  }
  const known = readFields(entry.all)
  const rest = /^[\w-]*/.exec(after)![0]
  const hasValue = /^\s*=/.test(after.slice(rest.length))
  const items = [...fields, ...othersOf(more, fields)]
    .filter(([name]) => !known.has(name))
    .map(([name, about], i): Completion => {
      const isWord = name === "month"
      return {
        label: name,
        kind: "parameter",
        hint: shorten(about.split(/\.(?= )/, 1)[0]!, 60),
        documentation: escapeMarkdown(about),
        sort: order(i),
        ...(hasValue
          ? {}
          : {
              insert: isWord ? `${name} = $1,$0` : `${name} = {$1},$0`,
              isSnippet: true,
            }),
      }
    })
  return { from: column - typed.length, to: column + rest.length, items }
}

/** What a language server knows besides our list. */
function othersOf(
  more: ServerCompletions | null,
  list: readonly (readonly [name: string, ...unknown[]])[]
): [name: string, about: string, usual?: string][] {
  const known = new Set(["preamble", "comment", ...list.map(([name]) => name)])
  return (more?.items ?? [])
    .map(({ label, about }): [string, string] => [
      label.replace("@", ""),
      shorten((about ?? "").replaceAll("`", ""), 400),
    ])
    .filter(([name]) => !known.has(name))
}

function entrySnippet(name: string, usual: string): string {
  if (name === "string") return '@string{$1 = "$2"\\}$0'
  const lines = usual
    .split(" ")
    .map((field, i) => `\t${field} = {$${i + 2}\\},\n`)
    .join("")
  return `@${name}{$1,\n${lines}\\}$0`
}

/**
 * The entry that `offset` is in, from behind its key. Null outside of one, and
 * within the value of a field.
 */
function entryAround(
  text: string,
  offset: number
): { before: string; all: string } | null {
  const start = /^[ \t]*@\s*(\w+)\s*[{(][ \t]*[^\s,{}()=]*/gm
  const from = Math.max(0, text.lastIndexOf("\n@", offset - 1))
  let entry: { from: number } | null = null
  start.lastIndex = from
  let until = text.length
  for (let match; (match = start.exec(text));) {
    if (match.index >= offset) {
      until = match.index
      break
    }
    entry = /^(?:string|comment|preamble)$/i.test(match[1]!)
      ? null
      : { from: start.lastIndex }
  }
  if (!entry || entry.from > offset) return null
  const before = text.slice(entry.from, offset)
  let depth = 0
  let quoted = false
  for (const [sign] of before.matchAll(/\\[^]|[{}"]/g)) {
    if (sign === "{") depth++
    else if (sign === "}") depth--
    else if (sign === '"' && depth === 0) quoted = !quoted
    if (depth < 0) return null
  }
  if (depth !== 0 || quoted) return null
  return { before, all: text.slice(entry.from, until) }
}

export function explainBibtex({
  lineText,
  column,
}: TextPlace): Explanation | null {
  const type = /^\s*@(\w+)/.exec(lineText)
  const field = /^\s*(\w+)\s*=/.exec(lineText)
  const [list, match] = type
    ? ([entryTypes, type] as const)
    : ([fields, field] as const)
  if (!match) return null
  const start = match[0].indexOf(match[1]!) + 1
  const end = start + match[1]!.length
  if (column < start || column > end) return null
  const about = list.find(([name]) => name === match[1]!.toLowerCase())?.[1]
  return about
    ? { blocks: [escapeMarkdown(about)], from: start, to: end }
    : null
}

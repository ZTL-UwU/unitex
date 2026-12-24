import type { Explanation, TextPlace } from "@unitex/editor/services"

import { builtinByName } from "./builtin.ts"
import { describeCommand, describeEntry, type Knowledge } from "./complete.ts"
import {
  contextAt,
  lineOffset,
  mayContinue,
  paragraphBefore,
} from "./context.ts"
import { environments } from "./data/environments.ts"
import { classes, packages } from "./data/packages.ts"
import { escapeMarkdown, markdownCode } from "./plain-text.ts"
import { isCitation, isReference } from "./scan-tex.ts"
import { describeLabel } from "./tex-file.ts"

/** What the command, label or source under the pointer is. */
export function explainLatex(
  place: TextPlace,
  { index }: Knowledge
): Explanation | null {
  const { path, line, column, lineText } = place
  const command = tokenAt(lineText, column, /\\(?:[a-zA-Z@]+\*?|.)/g)
  const key = command ?? tokenAt(lineText, column, /[^\s,{}[\]\\%#~$&]+/g)
  if (!key) return null

  const inLine = contextAt(lineText.slice(0, key.start))
  if (!inLine) return null
  if (
    !command &&
    inLine.open.length === 0 &&
    !mayContinue(lineText.slice(0, key.start))
  ) {
    return null
  }
  const text = place.text()
  const offset = lineOffset(text, line) + key.start
  index.update({ path, text })
  if (!index.file(path) || index.file(path)!.isVerbatim(offset)) return null
  const at = { from: key.start + 1, to: key.end + 1 }
  const where = (path: string, line: number) =>
    escapeMarkdown(`${path}, line ${line}`)

  if (command) {
    const name = command.text.slice(1)
    const own = index.commands().findLast((c) => c.name === name)
    if (own) {
      const source = markdownCode(own.source)
      const place = where(own.path, index.lineOf(own.path, own.at))
      return { blocks: [source, place], ...at }
    }
    const builtin =
      builtinByName.get(name) ?? builtinByName.get(name.replace("*", ""))
    return builtin ? { blocks: [describeCommand(builtin)], ...at } : null
  }

  const context = contextAt(paragraphBefore(text, offset))
  const argument = context?.open.at(-1)
  if (!argument?.command) return null
  const name = argument.command.replace("*", "")
  const isFirst = argument.before.every(({ isOption }) => isOption)

  if (argument.isOption ? name === "hyperref" : isFirst && isReference(name)) {
    const label = index.labels().find((label) => label.name === key.text)
    if (!label) return { blocks: ["No label has this name\\."], ...at }
    const place = where(label.path, index.lineOf(label.path, label.at))
    const about = describeLabel(label)
    return { blocks: about ? [about, place] : [place], ...at }
  }
  if (argument.isOption || !isFirst) return null
  if (isCitation(name)) {
    if (key.text === "*") return null
    const entry = index.entries().find((entry) => entry.key === key.text)
    if (!entry) return { blocks: ["No source has this key\\."], ...at }
    return { blocks: [describeEntry(entry)].filter(Boolean), ...at }
  }
  const about =
    name === "begin" || name === "end"
      ? environments.find((environment) => environment.name === key.text)?.about
      : name === "usepackage"
        ? packages.find(([name]) => name === key.text)?.[1]
        : name === "documentclass"
          ? classes.find(([name]) => name === key.text)?.[1]
          : undefined
  return about ? { blocks: [escapeMarkdown(about)], ...at } : null
}

function tokenAt(line: string, column: number, pattern: RegExp) {
  for (const { index: start, 0: text } of line.matchAll(pattern)) {
    const end = start + text.length
    if (start < column && column <= end + 1) return { start, end, text }
  }
  return null
}

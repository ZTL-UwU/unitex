/** Turns what Tinymist answers into what the editor shows. */
import type {
  Call,
  Completion,
  CompletionKind,
  Completions,
  Explanation,
} from "@unitex/editor/services"

import type {
  CompletionItem,
  CompletionList,
  Documentation,
  Hover,
  SignatureHelp,
} from "./lsp.ts"
import { safeMarkdown } from "./markdown.ts"
import type { Place } from "./place.ts"
import { wrapperName } from "./project-files.ts"

export function completionsOf(
  answer: CompletionList | CompletionItem[] | null | undefined,
  place: Place
): Completions | null {
  const { items, isIncomplete = false }: CompletionList = Array.isArray(answer)
    ? { items: answer }
    : (answer ?? { items: [] })
  const { column, lineText } = place
  // Tinymist lists a book twice, by key and by title. We show it once, and both
  // can be typed.
  const books = new Set(
    items.flatMap(({ kind, labelDetails }) =>
      kind === lsp.constant ? (labelDetails?.description ?? []) : []
    )
  )
  const isBook = ({ kind, label }: CompletionItem) =>
    kind === lsp.reference && books.has(label)
  const keys = new Set(items.filter(isBook).map(({ label }) => label))
  const isTitle = ({ kind, labelDetails }: CompletionItem) =>
    kind === lsp.constant && keys.has(labelDetails?.description ?? "")
  const known = items.flatMap((item) => {
    if (item.label.includes(wrapperName) || isTitle(item)) return []
    const columns = item.textEdit
      ? place.columnsOf(item.textEdit.range)
      : ([column, column] as const)
    return columns ? [{ item, start: columns[0], end: columns[1] }] : []
  })
  if (known.length === 0) return null
  // The editor replaces the same for all of them. The server can differ, so the
  // others put back what is only theirs to keep.
  const from = Math.min(column, ...known.map(({ start }) => start))
  const to = Math.max(column, ...known.map(({ end }) => end))
  const isName = ({ label, textEdit }: CompletionItem) =>
    textEdit?.newText === label
  const lastWay = new Map(
    items.flatMap(({ label, sortText }): [string, string][] => {
      const [, name] = /^(.+)\.(?:paren|bracket)$/.exec(label) ?? []
      return name && sortText ? [[name, `${sortText}~`]] : []
    })
  )
  const fits = expectedIn(items, lineText.slice(0, from - 1))
  const completions = known.map(({ item, start, end }) => {
    const before = lineText.slice(from - 1, start - 1)
    const after = lineText.slice(end - 1, to - 1)
    const known = completionOf(item, place, before, after)
    if (isBook(item)) known.kind = "citation"
    // `table` alone comes before `table()`, and hardly ever is what one wants.
    if (isName(item)) known.sort = lastWay.get(item.label) ?? known.sort
    // Its caption only fits between parentheses.
    if (item.label === "figure.bracket") {
      known.sort = lastWay.get("figure")?.replace("~", "!") ?? known.sort
    }
    if (fits(known)) known.sort = `!${known.sort}`
    return known
  })
  // `columns` before `column-gutter`, which few need.
  const parameters = completions.filter(({ kind }) => kind === "parameter")
  const lastSort = parameters
    .map(({ sort = "" }) => sort)
    .sort()
    .at(-1)
  for (const parameter of parameters) {
    if (!parameter.label.includes("-")) continue
    parameter.sort = `${lastSort}~${parameter.sort}`
  }
  return { items: completions, from, to, isIncomplete }
}

/** The numbers of `CompletionItemKind`, as Tinymist uses them. */
const lsp = {
  function: 3,
  field: 5,
  variable: 6,
  type: 7,
  module: 9,
  snippet: 15,
  file: 17,
  reference: 18,
  folder: 19,
  constant: 21,
}

const alignments = /^(?:left|center|right|start|end|top|horizon|bottom)$/

/**
 * Where a colour goes, Tinymist puts ways to make one first, and `red` far
 * behind `read`. It is the same with `center`. This says what belongs first.
 * Those ways are only there before something is typed, so names count, too.
 */
function expectedIn(items: readonly CompletionItem[], before: string) {
  const isWay = (name: string) =>
    items.some(({ kind, label }) => kind === lsp.snippet && label === name)
  const wantsColor =
    isWay("luma()") || /\b(?:fill|stroke|paint)\s*:\s*$/.test(before)
  const wantsAlignment = isWay("alignment") || /\balign\s*[:(]\s*$/.test(before)
  return ({ kind, label }: Completion) =>
    (wantsColor && kind === "color") ||
    (wantsAlignment && kind === "variable" && alignments.test(label))
}

/** For one row of the list. */
const maxHint = 40

function completionOf(
  item: CompletionItem,
  place: Place,
  before: string,
  after: string
): Completion {
  const { label, labelDetails, command, insertTextFormat, detail } = item
  const own = item.textEdit?.newText ?? item.insertText ?? label
  // Many are called snippets without having any place to fill in.
  const isSnippet = insertTextFormat === 2 && /[$\\}]/.test(own)
  const around = isSnippet
    ? (text: string) => text.replace(/[$\\}]/g, "\\$&")
    : (text: string) => text
  const kind = kindOf(item, own)
  const about =
    item.kind === lsp.reference
      ? captionIn(labelDetails?.description)
      : labelDetails?.description
  // Otherwise it says the same as the end of the row, or explains the item.
  const isSignature =
    detail !== undefined && detail === labelDetails?.description
  const documentation = item.documentation ?? (isSignature ? undefined : detail)
  const asksForCall = /ParameterHints$/.test(command?.command ?? "")
  return {
    label: label.replace(/\.paren$/, "()").replace(/\.bracket$/, "[]"),
    kind,
    hint: about && shorten(about),
    detail: isSignature && detail.length > maxHint ? detail : undefined,
    documentation: documentation && safeMarkdown(documentation),
    insert: around(before) + own + around(after),
    isSnippet,
    filter: before + typedFor(item, own),
    sort: item.sortText,
    asksAgain: /triggerSuggest/.test(command?.command ?? ""),
    describesCall: asksForCall,
    edits: item.additionalTextEdits?.map((edit) => place.editOf(edit)),
  }
}

/** Tinymist says `: A catFigure` about a figure with the caption "A cat". */
const captionIn = (about: string | undefined) =>
  about?.replace(/^: (?:(.*\S)\p{Lu}\p{L}*|(.*))$/u, "$1$2")

/** What people type to find it. */
function typedFor({ label, kind, labelDetails }: CompletionItem, own: string) {
  if (kind === lsp.reference) {
    return [label, labelDetails?.description].filter(Boolean).join(" ")
  }
  // Inside of a string, `"bold"` inserts what is between the quotes.
  if (label.startsWith('"') && !own.startsWith('"')) return own
  return label.replace(/\.(?:paren|bracket)$/, "")
}

function kindOf(item: CompletionItem, insert: string): CompletionKind {
  const about = item.labelDetails?.description ?? ""
  switch (item.kind) {
    case lsp.function:
      return about === "type" ? "type" : "function"
    case lsp.field:
      if (/unicode: /.test(item.detail ?? "")) return "symbol"
      return /^[^\s:]+: /.test(insert) ? "parameter" : "variable"
    case lsp.variable:
      if (item.label.startsWith('"')) return "constant"
      return /^(?:rgb|luma|oklab|oklch|cmyk|color)\W/.test(about)
        ? "color"
        : "variable"
    case lsp.type:
      return "type"
    case lsp.module:
      return "package"
    case lsp.snippet:
      return "snippet"
    case lsp.file:
      return "file"
    case lsp.folder:
      return "folder"
    case lsp.reference:
      return "label"
    default:
      return "constant"
  }
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > maxHint ? `${line.slice(0, maxHint - 1)}…` : line
}

export function explanationOf(
  answer: Hover | null | undefined,
  place: Place
): Explanation | null {
  if (!answer) return null
  const contents = Array.isArray(answer.contents)
    ? answer.contents
    : [answer.contents]
  const blocks = contents
    .flatMap((content) => partsOf(content))
    .map(safeMarkdown)
    // As in a document, so that the editor colours it.
    .map((block) => block.replace(/^```typst\n(?=let )/, "$&#"))
    .filter(Boolean)
  if (blocks.length === 0) return null
  // The declaration of `text` alone would fill the box.
  if (blocks.length > 1 && blocks[0]!.split("\n").length > maxDeclaration) {
    blocks.push(blocks.shift()!)
  }
  const columns = answer.range && place.columnsOf(answer.range)
  return { blocks, ...(columns && { from: columns[0], to: columns[1] }) }
}

const maxDeclaration = 14

/** Without the parameters one by one, which would be pages long. */
function partsOf(content: Documentation): Documentation[] {
  const { value } = typeof content === "string" ? { value: content } : content
  return value
    .split(/^# (?:Positional|Named|Rest) Parameters?$/m, 1)[0]!
    .split(/\n\n---\n\n/)
}

export function callOf(answer: SignatureHelp | null | undefined): Call | null {
  const { signatures = [], activeSignature = 0 } = answer ?? {}
  const signature = signatures[activeSignature]
  if (!signature) return null
  const active = signature.activeParameter ?? answer?.activeParameter
  const { label, documentation } = signature
  let from = label.indexOf("(") + 1
  const parameters = (signature.parameters ?? []).map((parameter) => {
    let [start, end] = Array.isArray(parameter.label)
      ? parameter.label
      : [label.indexOf(parameter.label, from), -1]
    if (start < 0) start = from
    // Tinymist names only `width:`, so the type goes up to the next one.
    if (end < 0) end = start + String(parameter.label).length
    from = end
    const about = parameter.documentation
    return { start, end, documentation: about && summaryOf(about) }
  })
  const call = { label, parameters, active }
  return {
    ...(label.length > maxLabel ? withoutTypes(call) : call),
    documentation: documentation && summaryOf(documentation),
  }
}

const maxLabel = 100

/** Keeps the type of the parameter at the caret only. `text` has 35. */
function withoutTypes({
  label,
  parameters,
  active,
}: Omit<Call, "documentation">) {
  const first = parameters[0]
  if (!first) return { label, parameters, active }
  let short = label.slice(0, first.start)
  const shortened = parameters.map(({ start, end, documentation }, index) => {
    const next = parameters[index + 1]
    const own =
      index === active
        ? label.slice(start, next ? next.start - 2 : closing(label, end))
        : label.slice(start, end).replace(/:$/, "")
    if (index > 0) short += ", "
    const place = { start: short.length, end: short.length + own.length }
    short += own
    return { ...place, documentation }
  })
  const last = parameters.at(-1)!
  return {
    label: short + label.slice(closing(label, last.end)),
    parameters: shortened,
    active,
  }
}

/** Where the list of parameters ends. */
const closing = (label: string, from: number) => {
  const end = label.lastIndexOf(") ->")
  return end >= from ? end : label.length - (label.endsWith(")") ? 1 : 0)
}

/** Up to the first example. */
function summaryOf(documentation: Documentation): string | undefined {
  const text = safeMarkdown(documentation)
  return text.split(/\n\n(?=\*\*Examples?\*\*|```)/, 1)[0]!.trim() || undefined
}

import type { CommandInfo } from "@unitex/compiler-api"
import type {
  Completion,
  Completions,
  TextPlace,
} from "@unitex/editor/services"

import {
  builtinByName,
  builtinCommands,
  unitCommands,
  type BuiltinCommand,
} from "./builtin.ts"
import {
  contextAt,
  endsInMaths,
  lineOffset,
  mayContinue,
  paragraphBefore,
  type Argument,
  type Context,
} from "./context.ts"
import {
  environments,
  figureBody,
  type EnvironmentInfo,
} from "./data/environments.ts"
import {
  classes,
  colors,
  commandOptions,
  environmentOptions,
  loads,
  options,
  packages,
  values,
} from "./data/packages.ts"
import { fileItems, takesFile } from "./files.ts"
import { escapeMarkdown, markdownCode } from "./plain-text.ts"
import type { ProjectIndex } from "./project-index.ts"
import { summarize, type BibEntry } from "./scan-bib.ts"
import { isCitation, isReference } from "./scan-tex.ts"
import { fileOf, symbolOf, type ServerCompletions } from "./server.ts"
import { describeLabel, isMaths, type TexFile } from "./tex-file.ts"

export interface Knowledge {
  index: ProjectIndex
  /** What the engine knows, as of the last build. */
  engineCommands: () => readonly CommandInfo[]
}

/** What the line before the caret is in, or null if it is only prose. */
export function lineContext({ lineText, column }: TextPlace) {
  const before = lineText.slice(0, column - 1)
  const inLine = contextAt(before)
  if (!inLine) return null
  const maths = /(?:^|[^\\])(?:\\\\)*\\([[(])$/.exec(before)
  const isHere = inLine.command !== null || inLine.open.length > 0 || maths
  return isHere || mayContinue(before) ? { inLine, maths } : null
}

/**
 * Everything that can follow at a place, or null if there is nothing. `more` is
 * what a language server says about the same place.
 */
export function completeLatex(
  place: TextPlace,
  { index, engineCommands }: Knowledge,
  more: ServerCompletions | null = null
): Completions | null {
  const { path, line, column, lineText } = place
  const before = lineText.slice(0, column - 1)
  const after = lineText.slice(column - 1)

  // Most calls come from prose. They end here, without reading the file.
  const outer = lineContext(place)
  if (!outer) return null
  const { inLine, maths } = outer

  const text = place.text()
  const offset = lineOffset(text, line) + column - 1
  const paragraph = paragraphBefore(text, offset)
  // A comment or `\verb` ends with its line, so the line has decided that.
  const context = contextAt(paragraph) ?? inLine
  const argument = context.open.at(-1)
  if (context.command === null && !argument && !maths) return null

  index.update({ path, text })
  const file = index.file(path)
  if (!file || file.isVerbatim(offset)) return null

  if (maths) return displayMaths(maths[1]!, before, after)

  const from = (typed: string) => column - typed.length
  if (context.command !== null) {
    const typed = paragraph.slice(context.command)
    return commandsAt({
      typed,
      after,
      from: from(typed),
      context,
      file,
      offset,
      paragraph,
      index,
      engine: engineCommands(),
      isPackage: /\.(?:sty|cls|def|clo|cfg)$/i.test(path),
      more: more?.items ?? [],
    })
  }
  const own = argumentAt(argument!, {
    typed: paragraph.slice(argument!.start),
    after,
    column,
    file,
    offset,
    index,
    path,
    more: more?.items ?? [],
  })
  return more && !isOfProject(argument!) ? withMore(own, more) : own
}

/** Whether the project alone decides what fits. A server sees only one file. */
function isOfProject({ command, isOption }: Argument): boolean {
  const name = command?.replace("*", "") ?? ""
  if (isOption) return name === "hyperref"
  return (
    /^(?:end|label|bibitem)$/.test(name) ||
    isReference(name) ||
    isCitation(name) ||
    takesFile(name) ||
    takesTerm.test(name)
  )
}

/** Adds what our lists do not have, behind them. */
function withMore(
  own: Completions | null,
  more: ServerCompletions
): Completions | null {
  const known = new Set(own?.items.map(({ label }) => label))
  const kind = own?.items[0]?.kind ?? "constant"
  const items = more.items
    .filter(({ label }) => !known.has(label))
    .map(({ label }, i): Completion => ({
      label,
      kind,
      sort: `1${String(i).padStart(5, "0")}`,
    }))
  if (own) return { ...own, items: [...own.items, ...items] }
  if (items.length === 0) return null
  return { from: more.from + 1, to: more.to + 1, items }
}

// ---- Commands ----

/** Commands whose argument names something new. */
const namesNew =
  /^(?:(?:New|Provide)(?:Expandable)?DocumentCommand|newcommand|providecommand|newrobustcmd|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter\w*|newlength|newsavebox|newif|DeclareSIUnit|[gex]?def|newfontfamily)$/
const namesOld = /^(?:renewcommand|renewrobustcmd|RenewDocumentCommand|let)$/
/** From a glossary. */
const takesTerm = /^(?:gls(?:pl|text|desc)?|Gls(?:pl)?|acr(?:short|long|full))$/
/** Text within a formula. */
const isText = /^(?:text\w*|mbox|intertext|operatorname|tag|label)$/
const takesUnit =
  /^(?:unit|si|qty|SI|qtyrange|qtylist|SIrange|SIlist|DeclareSIUnit)$/

interface CommandPlace {
  typed: string
  after: string
  from: number
  context: Context
  file: TexFile
  offset: number
  paragraph: string
  index: ProjectIndex
  engine: readonly CommandInfo[]
  isPackage: boolean
  more: ServerCompletions["items"]
}

/** What people most likely mean, in this order. */
const tiers = {
  /** Every day, and made for a formula or for text, as the place is. */
  common: 0,
  /** Every day in both, and what the project defines. */
  shared: 1,
  fitting: 2,
  /** Rare, and in both. */
  neutral: 3,
  /** For a formula, but this is text, or the reverse. */
  elsewhere: 4,
  /** Only the engine or a language server knows it. */
  engine: 5,
  /** From a package that the project does not load. */
  missing: 6,
}

interface Ranked {
  tier: number
  order: number
  item: Completion
}

function commandsAt(at: CommandPlace): Completions | null {
  const { typed, after, from, context, file, offset, index, engine } = at
  const argument = context.open.at(-1)
  const target =
    context.previous ??
    (argument && argument.before.length === 0 ? argument.command : null)
  if (target && namesNew.test(target)) return null

  const project = new Map(
    index
      .commands()
      // Not the name that is being typed in its definition.
      .filter(({ name, at }) => name !== typed.slice(1) || !isNear(at, offset))
      .map((command) => [command.name, command])
  )
  const known = (name: string) =>
    builtinByName.has(name) ||
    project.has(name) ||
    engine.some((command) => command.name === name)
  // Someone went back into a name. Otherwise what follows is other text.
  const rest = /^[a-zA-Z@]*/.exec(after)![0]
  const isInName = rest !== "" && known(typed.slice(1) + rest)
  const next = isInName ? after.slice(rest.length) : after
  const onlyName =
    (target !== null && namesOld.test(target)) || /^\*?[[{]/.test(next)

  const isInMaths =
    !(argument?.command && isText.test(argument.command)) &&
    (endsInMaths(at.paragraph) ||
      openEnvironments(file, offset).some(({ name }) => isMaths(name)))
  const mode = isInMaths ? "maths" : "text"
  const loaded = loadedPackages(index)
  const inEngine = new Set(engine.map(({ name }) => name))

  const ranked = new Map<string, Ranked>()
  const add = (tier: number, item: Completion) => {
    const known = ranked.get(item.label)
    if (known && known.tier <= tier) return
    ranked.set(item.label, { tier, order: ranked.size, item })
  }

  if (argument?.command && takesUnit.test(argument.command)) {
    for (const [name, symbol] of unitCommands) {
      add(tiers.common, { label: `\\${name}`, kind: "symbol", hint: symbol })
    }
  }
  const missingEnd = unclosed(file, offset)
  if (!onlyName) {
    if (missingEnd) {
      const label = `\\end{${missingEnd}}`
      add(tiers.common, { label, kind: "environment" })
    }
    add(tiers.common, beginItem)
    add(tiers.shared, endItem)
  }

  for (const command of builtinCommands) {
    const { name, from, isCommon } = command
    const isThere =
      !from || loaded.has(from) || inEngine.has(name.replace("*", ""))
    const isNeutral = command.mode === "any"
    const tier = !isThere
      ? tiers.missing
      : isNeutral
        ? isCommon
          ? tiers.shared
          : tiers.neutral
        : command.mode !== mode
          ? tiers.elsewhere
          : isCommon
            ? tiers.common
            : tiers.fitting
    add(tier, builtinItem(command, onlyName, isThere))
  }
  if (!onlyName) {
    for (const item of delimiterItems) {
      add(isInMaths ? tiers.common : tiers.elsewhere, item)
    }
  }
  for (const { name, args, source, path } of project.values()) {
    if (name.includes("@") && !at.isPackage) continue
    const builtin = builtinByName.get(name)
    ranked.delete(`\\${name}`)
    add(builtin?.isCommon ? tiers.common : tiers.shared, {
      ...commandItem(name, args, onlyName),
      hint: path.split("/").at(-1),
      documentation: markdownCode(source),
    })
  }
  for (const { name, args, optionalFirst } of engine) {
    if (ranked.has(`\\${name}`)) continue
    if (!at.isPackage && isInternal(name, inEngine)) continue
    const braces = "{}".repeat(Math.max(0, args - (optionalFirst ? 1 : 0)))
    add(
      tiers.engine,
      commandItem(name, (optionalFirst ? "[]" : "") + braces, onlyName)
    )
  }
  for (const { label: name, detail } of at.more) {
    if (ranked.has(`\\${name}`)) continue
    // The name that is being typed, or one that is in `project`.
    if (detail === "user-defined") continue
    if (!at.isPackage && isInternal(name, inEngine)) continue
    const symbol = symbolOf(detail)
    add(tiers.engine, {
      ...commandItem(name, "", onlyName),
      ...(symbol && { kind: "symbol" }),
      hint: symbol ?? fileOf(detail),
    })
  }

  return {
    from,
    to: isInName ? from + typed.length + rest.length : undefined,
    items: inOrder([...ranked.values()]),
  }
}

/**
 * Sorts by tier. Monaco puts a command that is typed in full before all others.
 * That is right for `\in` before `\int`, but in text `\sec` is on its way to
 * `\section`, `\it` to `\item`, and in a formula `\inf` to `\infty`.
 */
function inOrder(ranked: Ranked[]): Completion[] {
  ranked.sort((a, b) => a.tier - b.tier || a.order - b.order)
  /** The best tier of the commands that begin so. */
  const beginnings = new Map<string, number>()
  for (const { tier, item } of ranked) {
    if (tier > tiers.fitting) break
    for (let end = 2; end < Math.min(item.label.length, 7); end++) {
      const start = item.label.slice(0, end)
      if (!beginnings.has(start)) beginnings.set(start, tier)
    }
  }
  return ranked.map(({ tier, item }, index) => {
    const longer = beginnings.get(item.label) ?? Infinity
    const isOnItsWay =
      tier >= tiers.elsewhere ||
      (tier >= tiers.fitting && longer < tiers.fitting)
    return {
      ...item,
      sort: String(index).padStart(5, "0"),
      // Not the same as what is typed.
      ...(isOnItsWay && longer < Infinity && { filter: `${item.label} ` }),
    }
  })
}

const isNear = (at: number, offset: number) => at < offset && offset - at < 100

/** Names that TeX and packages have for themselves. */
function isInternal(name: string, all: ReadonlySet<string>): boolean {
  if (!/^[a-zA-Z]+\*?$/.test(name)) return true
  // The inside of environments: `\tabular` and `\endtabular`.
  if (all.has(`end${name}`)) return true
  if (name.startsWith("end") && all.has(name.slice(3))) return true
  // Interfaces for those who write packages, such as \IfClassLoadedTF.
  return (
    /^(?:XeTeX|Umath|Udel|If[A-Z]|[A-Z][a-z]+[A-Z][a-z])/.test(name) ||
    /^(?:the[a-zA-Z]+|tracing\w+|pdf\w+|ext\w+|text(?:legacy|font)\w*|capital\w+|\w+oldstyle|if\w*)$/.test(
      name
    ) ||
    /(?:hyphenmins?|penalt(?:y|ies)|default|DoNotUse|skipamount|code|mark|name|badness|hook)$/i.test(
      name
    )
  )
}

const plainArgs = (args: string) => args.replace(/[_^]/g, "")

/** `{$1}{$2}` for `[note]{a}{b}`: what is optional is left out. */
function snippetOf(name: string, args: string): string | null {
  let count = 0
  const places = args.replace(
    /\[[^\]]*\]|\{(?:[^{}]|\{[^}]*\})*\}|<[^>]*>/g,
    (group) => {
      if (group[0] === "[") return ""
      count++
      // Such as `{\name}`, which needs its backslash.
      const start = group.startsWith("{\\") ? "\\\\" : ""
      return group[0] === "<" ? `<$${count}>` : `{${start}$${count}}`
    }
  )
  return count === 0 ? null : `\\\\${name}${places}$0`
}

function commandItem(
  name: string,
  args: string,
  onlyName: boolean
): Completion {
  const label = `\\${name}`
  const snippet = onlyName ? null : snippetOf(name, args)
  return {
    label,
    kind: "command",
    ...(args && { labelDetail: plainArgs(args.replace(/\[[^\]]*\]/g, "")) }),
    ...(snippet && { insert: snippet, isSnippet: true }),
  }
}

function builtinItem(
  command: BuiltinCommand,
  onlyName: boolean,
  isThere: boolean
): Completion {
  const { name, args, from, symbol } = command
  const item = commandItem(name, args, onlyName)
  if (symbol) return { ...item, kind: "symbol", hint: symbol }
  if (name === "item" && !onlyName) item.insert = "\\item "
  if (name === "verb" && !onlyName) {
    Object.assign(item, { insert: "\\\\verb|$1|$0", isSnippet: true })
  }
  const first = /\{([^}]*)\}/.exec(args)?.[1]
  return {
    ...item,
    hint: from,
    documentation: describeCommand(command, !isThere),
    ...(item.isSnippet && first && opensList(name) && { asksAgain: true }),
  }
}

export function describeCommand(
  { name, args, from, about, symbol }: BuiltinCommand,
  isMissing = false
): string {
  const parts = [markdownCode(`\\${name}${args}`)]
  if (symbol) parts.push(symbol)
  if (about) parts.push(escapeMarkdown(about))
  if (isMissing) parts.push(`Needs ${markdownCode(`\\usepackage{${from}}`)}`)
  else if (from) parts.push(`From ${from}`)
  return parts.join("\n\n")
}

/** Whether there is something to choose in the first braces. */
const opensList = (name: string) =>
  isCitation(name) ||
  isReference(name) ||
  takesFile(name) ||
  Object.hasOwn(values, name) ||
  /^(?:usepackage|documentclass|RequirePackage|includeonly|textcolor|color|gls\w*|Gls)$/.test(
    name
  )

const beginItem: Completion = {
  label: "\\begin",
  labelDetail: "{environment}",
  kind: "environment",
  insert: "\\\\begin{$1}$0",
  isSnippet: true,
  asksAgain: true,
}

const endItem: Completion = {
  label: "\\end",
  labelDetail: "{environment}",
  kind: "environment",
  insert: "\\\\end{$1}$0",
  isSnippet: true,
  asksAgain: true,
}

/** They only match `\left`, not `\left(`, whose bracket has closed itself. */
const delimiterItems: Completion[] = [
  ["(", ")"],
  ["[", "]"],
  ["\\{", "\\}"],
  ["|", "|"],
  ["\\langle", "\\rangle"],
  ["\\lfloor", "\\rfloor"],
  ["\\lceil", "\\rceil"],
].map(([open, close]) => {
  const gap = open!.length > 2 ? " " : ""
  return {
    label: `\\left${open}`,
    labelDetail: ` \\right${close}`,
    kind: "snippet",
    filter: "\\left",
    insert: `${literal(`\\left${open}${gap}`)}$1${literal(`${gap}\\right${close}`)}$0`,
    isSnippet: true,
  }
})

/** For a snippet, where these signs mean something. */
function literal(text: string): string {
  return text.replace(/[\\$}]/g, "\\$&")
}

/** The editor has closed the bracket of `\[` or `\(` already. */
function displayMaths(
  open: string,
  before: string,
  after: string
): Completions {
  const close = open === "[" ? "]" : ")"
  const from = before.length - 1
  const isClosed = after.startsWith(close)
  return {
    from,
    to: isClosed ? before.length + 2 : undefined,
    items: [
      {
        label: `\\${open}`,
        labelDetail: open === "[" ? " formula on its own line" : " formula",
        kind: "snippet",
        insert: open === "[" ? "\\\\[\n\t$1\n\\\\]$0" : "\\\\($1\\\\)$0",
        isSnippet: true,
      },
    ],
  }
}

function loadedPackages(index: ProjectIndex): Set<string> {
  const loaded = new Set<string>()
  for (const name of [...index.packages(), ...index.classes()]) {
    loaded.add(name)
    for (const other of loads[name]?.split(" ") ?? []) loaded.add(other)
  }
  return loaded
}

// ---- Environments ----

/** Those that are open at `offset`, the innermost first. */
function openEnvironments(file: TexFile, offset: number) {
  const open: { name: string }[] = []
  for (const { isEnd, at, until, name } of file.edges) {
    if (until > offset) {
      if (at >= offset) break
      continue
    }
    if (!isEnd) open.unshift({ name })
    else {
      const begin = open.findIndex((other) => other.name === name)
      if (begin >= 0) open.splice(0, begin + 1)
    }
  }
  return open
}

/** Ends behind `offset` whose environment begins before it. */
function endsBehind(file: TexFile, offset: number): string[] {
  const ends: string[] = []
  const open: string[] = []
  for (const { isEnd, at, name } of file.edges) {
    if (at < offset) continue
    if (!isEnd) open.push(name)
    else if (open.at(-1) === name) open.pop()
    else ends.push(name)
  }
  return ends
}

const count = (names: readonly string[], name: string) =>
  names.filter((other) => other === name).length

/** The innermost environment if it has no end yet. */
function unclosed(file: TexFile, offset: number): string | null {
  const open = openEnvironments(file, offset).map(({ name }) => name)
  const [name] = open
  if (name === undefined) return null
  return count(endsBehind(file, offset), name) < count(open, name) ? name : null
}

interface ArgumentPlace {
  typed: string
  after: string
  column: number
  file: TexFile
  offset: number
  index: ProjectIndex
  path: string
  more: ServerCompletions["items"]
}

function environmentItems(at: ArgumentPlace): Completions {
  const { typed, after, column, file, offset, index } = at
  const rest = /^[a-zA-Z@*]*/.exec(after)![0]
  const isClosed = after[rest.length] === "}"
  const open = openEnvironments(file, offset).map(({ name }) => name)
  const ends = endsBehind(file, offset)
  // An end too many belongs to this one, whose name is being changed.
  const hasEnd =
    ends[0] !== undefined && count(ends, ends[0]) > count(open, ends[0])
  const loaded = loadedPackages(index)

  const all = new Map<string, EnvironmentInfo & { tier: number }>()
  for (const environment of environments) {
    const { name, from } = environment
    const isThere = !from || loaded.has(from)
    all.set(name, { ...environment, tier: isThere ? 0 : 2 })
  }
  for (const { name, args, path } of index.environments()) {
    let place = 0
    const braces = args
      .replace("[]", "")
      .replace(/\{\}/g, () => `{$${++place}}`)
    const from = path.split("/").at(-1)
    all.set(name, { name, from, about: "", args: braces, tier: 1 })
  }
  for (const { label: name, detail } of at.more) {
    if (all.has(name) || detail === "user-defined") continue
    all.set(name, { name, from: fileOf(detail), about: "", tier: 1 })
  }

  const items = [...all.values()]
    .map((environment, order) => ({ environment, order }))
    .sort(
      (a, b) => a.environment.tier - b.environment.tier || a.order - b.order
    )
    .map(({ environment }, order): Completion => {
      const { name, from, about, args = "", tier } = environment
      const isFigure = /^figure\*?$/.test(name)
      const hasPicture = isFigure && loaded.has("graphicx")
      const body = hasPicture ? figureBody : environment.body
      return {
        label: name,
        kind: "environment",
        hint: from,
        documentation:
          [
            about && escapeMarkdown(about),
            tier === 2 && `Needs ${markdownCode(`\\usepackage{${from}}`)}`,
          ]
            .filter(Boolean)
            .join("\n\n") || undefined,
        sort: String(order).padStart(5, "0"),
        ...(hasEnd
          ? { insert: `${name}}` }
          : {
              insert: environmentSnippet(name, args, body),
              isSnippet: true,
              ...(hasPicture && { asksAgain: true }),
            }),
      }
    })
  const end = column + rest.length + (isClosed ? 1 : 0)
  return { from: column - typed.length, to: end, items }
}

/** From behind `\begin{` to the end of the environment. */
function environmentSnippet(name: string, args: string, body = "$0"): string {
  const places = args.match(/\$[1-9]/g)?.length ?? 0
  const lines = body
    // The places of the arguments come first.
    .replace(/\$([1-9])/g, (_, number) => `$${Number(number) + places}`)
    .split("\n")
    .map((line) => `\t${line}\n`)
    .join("")
  const end = body.includes("$0") ? "" : "$0"
  const all = `${name}}${args}\n${lines}\\end{${name}}`
  // Braces and backslashes are text here, and only `$1` is a place.
  return (
    all
      .split(/(\$\d)/)
      .map((part, i) => (i % 2 ? part : literal(part)))
      .join("") + end
  )
}

function endItems(at: ArgumentPlace): Completions | null {
  const { typed, after, column, file, offset } = at
  const names = new Set(openEnvironments(file, offset).map(({ name }) => name))
  if (names.size === 0) return null
  const rest = /^[a-zA-Z@*]*/.exec(after)![0]
  const isClosed = after[rest.length] === "}"
  return {
    from: column - typed.length,
    to: column + rest.length + (isClosed ? 1 : 0),
    items: [...names].map((name, i) => ({
      label: name,
      kind: "environment",
      insert: `${name}}`,
      sort: String(i),
    })),
  }
}

// ---- Arguments ----

function argumentAt(
  { command, isOption, before }: Argument,
  at: ArgumentPlace
): Completions | null {
  if (command === null) return null
  const { typed, after, column, index } = at
  const name = command.replace("*", "")
  const braces = before.filter(({ isOption }) => !isOption)

  if (isOption) {
    if (name === "hyperref") return keysAt(at, labelItems(index))
    const list = optionsOf(name, braces[0]?.text, after)
    return list ? optionItems(list, at) : null
  }

  const isFirst = braces.length === 0
  if (name === "begin" && isFirst) return environmentItems(at)
  if (name === "end" && isFirst) return endItems(at)
  if (isReference(name) && (isFirst || name.endsWith("range"))) {
    return keysAt(at, labelItems(index))
  }
  if (isCitation(name) && isFirst) return keysAt(at, citationItems(index))
  if (name === "label" && isFirst) {
    // Names that something refers to already.
    const known = new Set(index.labels().map(({ name }) => name))
    const missing = [...index.references()].filter((key) => !known.has(key))
    return missing.length === 0
      ? null
      : keysAt(at, plainItems(missing, "label"))
  }
  if (name === "bibitem" && isFirst) return keysAt(at, missingEntries(index))
  if (takesTerm.test(name)) {
    const items = index.terms().map(({ name, text }): Completion => ({
      label: name,
      kind: "variable",
      hint: text,
      filter: `${name} ${text}`,
    }))
    return keysAt(at, items)
  }
  if (takesFile(name) && isFirst) {
    const rest = /^[^{},\\%]*?(?=\s*[},])/.exec(after)?.[0] ?? ""
    const isList = name === "bibliography" || name === "includeonly"
    const part = isList ? typed.slice(typed.lastIndexOf(",") + 1) : typed
    const start = part.trimStart()
    const items = fileItems(name, start, index, at.path)
    if (items.length === 0) return null
    return { items, from: column - start.length, to: column + rest.length }
  }
  if (/^(?:usepackage|RequirePackage)$/.test(name)) {
    const own = projectFiles(index, /\.sty$/i)
    return keysAt(at, [
      ...plainItems(own, "package"),
      ...described(packages, "package"),
    ])
  }
  if (/^(?:documentclass|LoadClass)$/.test(name)) {
    const own = projectFiles(index, /\.cls$/i)
    return keysAt(at, [
      ...plainItems(own, "package"),
      ...described(classes, "package"),
    ])
  }
  if (/^(?:textcolor|color|colorbox|pagecolor|fcolorbox)$/.test(name)) {
    if (!isFirst && !(name === "fcolorbox" && braces.length === 1)) return null
    const own = index.colors().map(({ name, text }): Completion => ({
      label: name,
      kind: "color",
      hint: text,
    }))
    return keysAt(at, [...own, ...plainItems(colors.split(" "), "color")])
  }
  if (isFirst && Object.hasOwn(values, name)) {
    const own =
      name === "bibliographystyle" ? projectFiles(index, /\.bst$/i) : []
    const list = [...own, ...values[name]!.split(" ")]
    return keysAt(at, plainItems(list, "constant"))
  }
  return null
}

/** One of several keys, separated by commas. */
function keysAt(
  { typed, after, column }: ArgumentPlace,
  items: Completion[]
): Completions | null {
  if (items.length === 0) return null
  const start = typed.slice(typed.lastIndexOf(",") + 1).trimStart()
  // An argument from the line before.
  const key = start.slice(start.lastIndexOf("\n") + 1).trimStart()
  const rest = /^[^\s,{}[\]\\%]*/.exec(after)![0]
  return {
    from: column - key.length,
    to: column + rest.length,
    items: items.map((item, i) => ({
      ...item,
      sort: String(i).padStart(5, "0"),
    })),
  }
}

const plainItems = (
  names: Iterable<string>,
  kind: Completion["kind"]
): Completion[] => [...names].map((label) => ({ label, kind }))

const described = (
  list: readonly [name: string, about: string][],
  kind: Completion["kind"]
): Completion[] =>
  list.map(([label, about]) => ({
    label,
    kind,
    hint: about.split(/\.(?= )/, 1)[0],
    documentation: escapeMarkdown(about),
  }))

/** Names of files without folder and extension. */
const projectFiles = (index: ProjectIndex, pattern: RegExp) =>
  index.paths
    .filter((path) => pattern.test(path))
    .map((path) => path.replace(pattern, ""))

function labelItems(index: ProjectIndex): Completion[] {
  const seen = new Set<string>()
  return index.labels().flatMap((label) => {
    const { name, path } = label
    const about = label.about()
    if (seen.has(name)) return []
    seen.add(name)
    return {
      label: name,
      kind: "label",
      hint: about,
      documentation: [describeLabel(label), escapeMarkdown(path)]
        .filter(Boolean)
        .join("\n\n"),
      filter: `${name} ${about}`,
    }
  })
}

function citationItems(index: ProjectIndex): Completion[] {
  return index.entries().map((entry) => {
    const { short, authors, title, year } = summarize(entry)
    // Monaco compares only the first 128 characters.
    const found = `${entry.key} ${short} ${title}`
    const bare = found.normalize("NFD").replace(/\p{M}/gu, "")
    const isLong = found.length > 60
    const names = authors.replace(/;/g, "").slice(0, isLong ? 60 : undefined)
    return {
      label: entry.key,
      kind: "citation",
      hint: [short, title].filter(Boolean).join(": ").slice(0, 80),
      documentation: describeEntry(entry),
      filter: `${bare.slice(0, 90)} ${names} ${year}`,
    }
  })
}

export function describeEntry(entry: BibEntry): string {
  const { authors, title, year, source } = summarize(entry)
  return [
    title && `**${escapeMarkdown(title)}**`,
    authors && escapeMarkdown(authors),
    [source, year].filter(Boolean).map(escapeMarkdown).join(", "),
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** Keys that the text cites and no file has. */
export function missingEntries(index: ProjectIndex): Completion[] {
  const known = new Set(index.entries().map(({ key }) => key))
  const missing = [...index.citations()].filter(
    (key) => key !== "*" && !known.has(key)
  )
  return plainItems(missing, "citation")
}

function optionsOf(
  command: string,
  first: string | undefined,
  after: string
): string | null {
  if (command === "begin") return environmentOptions[first ?? ""] ?? null
  if (/^(?:usepackage|RequirePackage|documentclass|LoadClass)$/.test(command)) {
    // The name comes behind the options.
    const name = /^[^\]]*\]\s*\{\s*([^\s,}]+)/.exec(after)?.[1]
    const isClass = /class$/i.test(command)
    return options[name ?? (isClass ? "article" : "")] ?? null
  }
  return commandOptions[command] ?? null
}

function optionItems(list: string, at: ArgumentPlace): Completions | null {
  const { typed, after, column } = at
  const part = typed.slice(typed.lastIndexOf(",") + 1).trimStart()
  if (part.includes("=")) return null
  const earlier = typed.slice(0, typed.lastIndexOf(",") + 1)
  const used = new Set(
    Array.from(earlier.matchAll(/(?:^|,)\s*([^=,]+)/g), (match) =>
      match[1]!.trim()
    )
  )
  const rest = /^[\w -]*/.exec(after)![0]
  const hasValue = after[rest.length] === "="
  const items = list
    .split(" ")
    .map((option) => option.replaceAll("\u00a0", " "))
    .filter((option) => !used.has(option.replace("=", "")))
    .map((option, i): Completion => ({
      label: option.replace(/=$/, ""),
      kind: "parameter",
      insert: hasValue ? option.replace(/=$/, "") : option,
      sort: String(i).padStart(5, "0"),
    }))
  return {
    from: column - part.length,
    to: column + rest.trimEnd().length,
    items,
  }
}

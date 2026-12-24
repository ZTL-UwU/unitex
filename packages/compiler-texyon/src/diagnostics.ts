import type { Diagnostic, DiagnosticFile } from "@unitex/compiler-api"
import { parseLatexLog } from "@unitex/compiler-node/latex-log"
import { projectPathSchema } from "@unitex/project-model"

import type { EngineDiagnostic, PackageState } from "./engine.ts"
import { isFromHooks } from "./hooks.ts"
import { findPositions } from "./log-positions.ts"
import * as text from "./text.ts"

export interface DiagnosticContext {
  log: readonly string[]
  isInProject: (path: string) => boolean
  /** A line as the engine got it, and a column of the file for one of it. */
  lineOf: (path: string, line: number) => string | null
  columnOf: (path: string, line: number, column: number) => number
  packages: PackageState["index"]
  /**
   * `settled`: as they will stay. `changing`: they do not settle. `unknown`:
   * TeX never got to the end, so LaTeX knows nothing about them.
   */
  references: "settled" | "changing" | "unknown"
}

const limit = 500

export function convertDiagnostics(
  items: readonly EngineDiagnostic[],
  context: DiagnosticContext
): Diagnostic[] {
  const positions = findPositions(items, context.log, context.lineOf)
  const found = new Map<string, Diagnostic>()
  const add = (item: Diagnostic) => {
    if (found.size < limit) found.set(JSON.stringify(item), item)
  }

  // LaTeX warns about a missing image, and then TeX fails to load it. The
  // warning is clearer, so it becomes the error.
  const unloadable = new Set(items.map(({ message }) => nameOf(message)))
  const notFound = new Set(items.map(({ message }) => notFoundIn(message)))
  const isRepeated = ({ message }: EngineDiagnostic) => {
    const name = nameOf(message)
    return name !== undefined && notFound.has(name)
  }

  const characters = new Map<string, { item: Diagnostic; missing: string }>()
  let lost: EngineDiagnostic | null = null
  for (const item of items) {
    if (isFromHooks(item) || isNoise(item, context) || isRepeated(item)) {
      continue
    }
    const isSamePlace = lost?.path === item.path && lost?.line === item.line
    // After a missing file, LaTeX asks for another name until TeX gives up.
    if (lost && isSamePlace && isAskingAgain(item)) continue
    if (isMissingFile(item)) lost = item

    const file = fileOf(item.path, context)
    const range = file && item.line ? rangeOf(item, positions, context) : null

    const character =
      /^Missing character: There is no (.+) \((?:U\+|")\w+\) in font (.+?)!?$/u.exec(
        item.message
      )
    if (character) {
      const [, missing, font] = character
      const key = `${item.path}:${item.line}:${font}`
      const known = characters.get(key)
      if (known) known.missing += ` ${missing}`
      else {
        const message = `Missing in font ${fontName(font!)}: `
        const item: Diagnostic = {
          severity: "warning",
          message,
          file,
          range,
          hints: [],
        }
        characters.set(key, { item, missing: missing! })
      }
      continue
    }
    const name = notFoundIn(item.message)
    const isImage = name !== undefined && unloadable.has(name)
    add({
      ...describe(item, context),
      ...(isImage && { severity: "error" }),
      file,
      range,
    })
  }
  for (const { item, missing } of characters.values()) {
    add({ ...item, message: item.message + missing })
  }
  return [...found.values()]
}

/** Such as `[lmroman10-regular]:mapping=tex-text;`. */
const fontName = (font: string) => font.replace(/^\[?([^\]:]+).*$/u, "$1")

const notFoundIn = (message: string) =>
  /^File [`'](.+)' not found$/.exec(message)?.[1]
const nameOf = (message: string) =>
  /^Unable to load picture or PDF file '(.+)'$/.exec(message)?.[1]

const isMissingFile = ({ severity, message }: EngineDiagnostic) =>
  severity === "error" && /^! LaTeX Error: File .* not found/.test(message)

const isAskingAgain = ({ message }: EngineDiagnostic) =>
  message.startsWith("Undefined control sequence") ||
  /File `\.' not found|^The file \. failed to load/.test(message)

function isNoise(
  { severity, message, path }: EngineDiagnostic,
  { references }: DiagnosticContext
): boolean {
  if (severity === "info" && !isBox(message)) return true
  // hooks.ts reads old databases then, whose encoding is no one's mistake.
  if (path?.endsWith(".aux") && message.startsWith("Invalid UTF-8")) return true
  // The files that LaTeX writes for its next pass.
  if (/^No file .*\.(?:aux|toc|lof|lot|out)\b/.test(message)) return true
  if (references === "changing") return false
  if (/^Rerun to get|\. Rerun to get|run LaTeX again/.test(message)) return true
  return (
    references === "unknown" &&
    /^(?:Reference|Citation) .* undefined$|^There were undefined/.test(message)
  )
}

const isBox = (message: string) => /^(?:Over|Under)full \\/.test(message)

function describe(
  { severity, message, help }: EngineDiagnostic,
  { packages }: DiagnosticContext
): Pick<Diagnostic, "severity" | "message" | "hints" | "missing"> {
  const says = (message: string) => ({
    severity: "warning" as const,
    message,
    hints: [],
  })
  if (/\(re\)run (?:Biber|BibTeX)\b/.test(message)) return says(text.needsBiber)
  if (/^No file .*\.(?:ind|gls|acr|nls)\b/.test(message)) {
    return says(text.needsMakeindex)
  }
  if (isBox(message)) return { severity: "info", message, hints: [] }

  const short = shorten(message)
  const missing = missingIn(short)
  const hint = missing && hintFor(missing, packages)
  const hints = isGeneric(help) ? [] : [help.join(" ")]
  if (hint) hints.unshift(hint)
  return {
    severity,
    message: short,
    hints,
    ...(missing && { missing }),
  }
}

/** Without what TeX says to someone at a terminal. */
const shorten = (message: string) =>
  message
    .replace(/\p{Cc}+/gu, " ")
    .replace(/^! /, "")
    .replace(/ See the .* (?:documentation|Companion|manual).*$/, "")
    .replace(/; this may be but usually is not a fontspec bug\..*$/, "")
    .trim()

const isGeneric = (help: string[]) =>
  help.length === 0 ||
  /^(?:This error message was generated|\(That was another|Your command was ignored)/.test(
    help[0]!
  )

function missingIn(message: string): Diagnostic["missing"] {
  const font = /="([^"/:]+)[^"]*".* not loadable/.exec(message)?.[1]
  if (font) return { kind: "font", name: font.replace(/^\[|\]$/g, "") }
  return parseLatexLog(`! ${message}\n`, { files: [], maxPrintLine: 0 })[0]
    ?.missing
}

function hintFor(
  { kind }: NonNullable<Diagnostic["missing"]>,
  packages: PackageState["index"]
) {
  if (kind === "font") return text.missingFontHint
  return kind === "package" ? text.missingPackageHint[packages] : null
}

function fileOf(
  path: string | null,
  { isInProject }: DiagnosticContext
): DiagnosticFile | null {
  if (path === null) return null
  const parsed = projectPathSchema.safeParse(path)
  if (parsed.success && isInProject(path)) {
    return { in: "project", path: parsed.data }
  }
  const name = path.split("/").at(-1)
  return name ? { in: "toolchain", name } : null
}

function rangeOf(
  item: EngineDiagnostic,
  positions: ReturnType<typeof findPositions>,
  { columnOf }: DiagnosticContext
) {
  const line = item.line!
  const range = positions.get(item)
  if (range?.column === undefined) return { line }
  const inFile = (column: number) => columnOf(item.path!, line, column)
  const column = inFile(range.column)
  if (column < 1) return { line }
  const { endColumn } = range
  return { line, column, ...(endColumn && { endColumn: inFile(endColumn) }) }
}

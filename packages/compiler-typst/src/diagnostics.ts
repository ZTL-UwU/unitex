import type {
  Diagnostic,
  DiagnosticFile,
  DiagnosticRange,
} from "@unitex/compiler-api"
import type { ProjectPath } from "@unitex/project-model"

/** What the CJK fonts are called, in every place that asks for them. */
export const cjkFont = "Noto Sans CJK"

/** What typst.ts reports with its diagnostics format 3. */
export interface RawDiagnostic {
  /** Such as `@preview/cetz:0.3.4`, or empty for the project. */
  package: string
  /** With a leading slash. Empty if there is no place. */
  path: string
  /** `line:column-line:column`, from 0, in Unicode characters. Can be empty. */
  range: string
  /** A `hint` belongs to the diagnostic before it. */
  severity: "error" | "warning" | "hint"
  message: string
}

/** The text of a file, or undefined if there is no such file. */
export type ReadSource = (
  packageName: string,
  path: string
) => string | undefined

export function convertDiagnostics(
  raw: RawDiagnostic[],
  read: ReadSource
): Diagnostic[] {
  const items: Diagnostic[] = []
  for (const { message, severity, ...place } of raw) {
    const { file, range } = convertPlace(place, read)
    if (severity === "hint") {
      // One step on the way to the error, such as "while calling f".
      const name = file && (file.in === "project" ? file.path : file.name)
      const where = name && (range ? `${name}:${range.line}` : name)
      items.at(-1)?.hints.push(where ? `${message} (${where})` : message)
    } else {
      items.push({ severity, file, range, ...convertMessage(message) })
    }
  }
  return items
}

/**
 * The messages in an error of a PDF export, which typst.ts gives as the text of
 * a Rust value: `[SourceDiagnostic { ..., message: "...", ... }]`.
 */
export function messagesOf(error: unknown): string[] {
  const text = error instanceof Error ? error.message : String(error)
  const messages = Array.from(
    text.matchAll(/\bmessage: "((?:[^"\\]|\\.)*)"/g),
    ([, message]) => message!.replace(/\\(.)/g, "$1")
  )
  return messages.length > 0 ? messages : [text]
}

function convertMessage(
  message: string
): Pick<Diagnostic, "message" | "hints" | "missing"> {
  // typst.ts joins the hints with ", ", which they can also contain.
  const [, main = message, hint] = /^(.*?), hints: (.*)$/s.exec(message) ?? []
  const hints = hint === undefined ? [] : [hint]

  // The files are in memory, so nothing can deny access to them. typst.ts has
  // no other way to say that one does not exist.
  if (main === "failed to load file (access denied)") {
    return { message: "file not found", hints }
  }
  const name = /^package not found \(searched for (@.+)\)$/.exec(main)?.[1]
  return name
    ? { message: main, hints, missing: { kind: "package", name } }
    : /^unknown font family: noto sans cjk/.test(main)
      ? { message: main, hints, missing: { kind: "font", name: cjkFont } }
      : { message: main, hints }
}

function convertPlace(
  raw: Pick<RawDiagnostic, "package" | "path" | "range">,
  read: ReadSource
): { file: DiagnosticFile | null; range: DiagnosticRange | null } {
  const text = read(raw.package, raw.path)
  if (text === undefined) return { file: null, range: null }

  const file: DiagnosticFile = raw.package
    ? { in: "toolchain", name: raw.package + raw.path }
    : { in: "project", path: raw.path.slice(1) as ProjectPath }
  const match = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(raw.range)
  if (!match) return { file, range: null }
  const [line, column, endLine, endColumn] = match.slice(1).map(Number)
  const start = locate(text, line!, column!)
  const end = locate(text, endLine!, endColumn!)
  return {
    file,
    range: { ...start, endLine: end.line, endColumn: end.column },
  }
}

/**
 * Typst counts Unicode characters, and ends lines at more characters than
 * Monaco does.
 */
function locate(text: string, typstLine: number, typstColumn: number) {
  let offset = 0
  let line = 1
  let lineStart = 0
  let left = typstLine
  for (const { 0: end, index } of text.matchAll(
    /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g
  )) {
    if (left-- === 0) break
    offset = index + end.length
    if (/[\r\n]/.test(end)) {
      line++
      lineStart = offset
    }
  }
  for (let i = 0; i < typstColumn && offset < text.length; i++) {
    offset += text.codePointAt(offset)! > 0xffff ? 2 : 1
  }
  return { line, column: offset - lineStart + 1 }
}

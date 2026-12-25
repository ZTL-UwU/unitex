import type {
  Diagnostic,
  DiagnosticFile,
  DiagnosticRange,
} from "@unitex/compiler-api"
import type { FileContent, ProjectPath } from "@unitex/project-model"

const maxItems = 200
const maxMessage = 4096

/**
 * Reads what `typst compile --diagnostic-format short` prints. This format
 * leaves out hints. `files` are those of the project.
 */
export function parseTypstShort(
  output: string,
  files: ReadonlyMap<ProjectPath, FileContent>
): Diagnostic[] {
  const items: Diagnostic[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^(?:(.+?):(\d+):(\d+): )?(error|warning): (.*)$/.exec(line)
    if (!match) {
      // A message can have several lines.
      const last = items.at(-1)
      if (last && line) last.message = cut(`${last.message}\n${line}`)
      continue
    }
    if (items.length === maxItems) break
    const [, path, row, column, severity, message] = match
    const item: Diagnostic = {
      severity: severity as "error" | "warning",
      message: cut(message!),
      ...(path === undefined
        ? { file: null, range: null }
        : findPlace(path, Number(row), Number(column), files)),
      hints: [],
    }
    const missing = /^package not found \(searched for (@.+)\)$/.exec(message!)
    if (missing) item.missing = { kind: "package", name: missing[1]! }
    items.push(item)
  }
  return items
}

const cut = (message: string) => message.slice(0, maxMessage)

function findPlace(
  name: string,
  row: number,
  column: number,
  files: ReadonlyMap<ProjectPath, FileContent>
): { file: DiagnosticFile; range: DiagnosticRange | null } {
  const path = name.replaceAll("\\", "/").normalize("NFC") as ProjectPath
  const content = files.get(path)
  if (content) {
    const range =
      content.kind === "text" ? locate(content.text, row, column) : null
    return { file: { in: "project", path }, range }
  }
  const shown = path.startsWith("@")
    ? path
    : path.slice(path.lastIndexOf("/") + 1)
  return {
    file: { in: "toolchain", name: shown || "typst" },
    range: row > 0 ? { line: row, column: column + 1 } : null,
  }
}

/**
 * Typst counts lines from 1, but columns from 0 and in Unicode characters. It
 * also ends lines at more characters than Monaco does.
 */
function locate(
  text: string,
  typstRow: number,
  typstColumn: number
): DiagnosticRange | null {
  if (typstRow < 1) return null
  let offset = 0
  let line = 1
  let lineStart = 0
  let left = typstRow - 1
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

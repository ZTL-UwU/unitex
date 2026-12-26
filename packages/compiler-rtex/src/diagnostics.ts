import type { Diagnostic } from "@unitex/compiler-api"
import { parseLatexLog } from "@unitex/compiler-node/latex-log"
import type { ProjectPath } from "@unitex/project-model"

import { buildFolder, projectFolder, type CoreDiagnostic } from "./core.ts"
import * as text from "./text.ts"

const limit = 500

export interface LogOptions {
  files: Iterable<string>
  main: ProjectPath
  /** What the core says besides: it runs the other programs. */
  items: readonly CoreDiagnostic[]
}

/** The diagnostics of a full run. */
export function readLog(
  log: Uint8Array,
  { files, main, items }: LogOptions
): Diagnostic[] {
  // rtex reads the start of the main file from a file of its own, with the same
  // lines, and the whole project from copies.
  const shown = new TextDecoder()
    .decode(log)
    .replace(/(?:\.\/)?rtex-preamble\.tex/g, () => `./${main}`)
    .replace(copies, "./")
  const found = parseLatexLog(shown, { files, maxPrintLine: 0 })
    .filter((item) => !isNoise(item))
    .map(describe)
  if (
    items.some(({ message }) => message.startsWith("biber could not be run"))
  ) {
    found.push(says("warning", text.needsBibliography("Biber")))
  }
  const known = new Map(found.map((item) => [JSON.stringify(item), item]))
  return [...known.values()].slice(0, limit)
}

const copies = new RegExp(
  `(?:${buildFolder}/(?:bg/)?(?:src-body-\\w+|src|export-src)|${projectFolder})/`,
  "g"
)

export const says = (
  severity: Diagnostic["severity"],
  message: string
): Diagnostic => ({ severity, message, file: null, range: null, hints: [] })

/** What a run says about itself, or about the next one. */
const noise = [
  /^No file .*\.(?:aux|toc|lof|lot|out|bbl|ind)\b/,
  // The driver does.
  /^Package imakeidx Warning: Remember to run/,
  /^Rerun to get|\. Rerun to get|run LaTeX again|[Rr]erun LaTeX/,
  // graphicx loads epstopdf even for projects without EPS images. The
  // browser never enables shell escape. Keep actual conversion errors.
  /^Package epstopdf Warning: Shell escape feature is not enabled\.$/,
]
function isNoise({ message, file }: Diagnostic) {
  if (file?.in === "toolchain" && /^rtex-/.test(file.name)) return true
  return noise.some((pattern) => pattern.test(message))
}

function describe(item: Diagnostic): Diagnostic {
  return /^No file .*\.(?:gls|acr|nls)\b/.test(item.message)
    ? {
        ...item,
        severity: "warning",
        message: text.needsProgram(
          item.message.includes(".nls") ? "nomenclature" : "glossary"
        ),
      }
    : item
}

/** Errors in a unit that was typeset on its own, whose lines count from 1. */
export const liveDiagnostics = (
  items: readonly CoreDiagnostic[],
  path: ProjectPath | undefined,
  first: number
): Diagnostic[] =>
  items
    .map((item) => ({ ...item, message: item.message.replace(/^! /, "") }))
    // Sometimes the engine only knows that something is wrong.
    .filter(({ message }) => message !== "")
    .map(({ severity, message, line }) => ({
      severity,
      message,
      file: path === undefined ? null : { in: "project", path },
      range:
        path === undefined || line === null
          ? null
          : { line: Math.max(first + line - 1, 1) },
      hints: [],
    }))

import type { Diagnostic } from "@unitex/compiler-api"
import { parseLatexLog } from "@unitex/compiler-node/latex-log"

import type { Finished } from "./build.ts"
import type { Exceeded } from "./engine.ts"
import { share } from "./limits.ts"
import * as text from "./text.ts"

export const limit = 500

/** The diagnostics of a run. `files` are the paths in the project. */
export const readLog = (log: string, files: Iterable<string>): Diagnostic[] =>
  distinct(readAll(log, files)).slice(0, limit)

/** Also those that are there more than once. */
export const readAll = (log: string, files: Iterable<string>): Diagnostic[] =>
  parseLatexLog(log, { files, maxPrintLine: 0 })
    .filter((item) => !isNoise(item))
    .map(describe)

export const distinct = (items: readonly Diagnostic[]): Diagnostic[] => [
  ...new Map(items.map((item) => [JSON.stringify(item), item])).values(),
]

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
function isNoise({ message }: Diagnostic) {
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

export function diagnose(
  { log, failure, written, isFatal }: Finished,
  files: Iterable<string>,
  name: string,
  timeoutMs: number
): Diagnostic[] {
  const items = readLog(log, files)
  // Also if the project has a .bbl, because that can be old.
  if (written.has(`${name}.bcf`))
    items.push(says("warning", text.needsBibliography("Biber")))
  const why = failure && limitMessage(failure.exceeded, timeoutMs)
  if (why) items.unshift(says("error", why))
  else if (
    (failure || isFatal) &&
    !items.some((item) => item.severity === "error")
  )
    items.unshift(says("error", text.stopped))
  return items
}

/** What ended the run, if it was not the document. */
function limitMessage(
  exceeded: Exceeded | null,
  timeoutMs: number
): string | null {
  switch (exceeded) {
    case "time":
      return text.outOfTime(Math.round((timeoutMs * share) / 1000))
    case "memory":
      return text.outOfMemory
    case "storage":
      return text.outOfStorage
    case "network":
      return text.unreachable
    default:
      return null
  }
}

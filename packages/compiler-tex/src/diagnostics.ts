import type { Diagnostic } from "@unitex/compiler-api"
import { parseLatexLog } from "@unitex/compiler-node/latex-log"

import * as text from "./text.ts"

const limit = 500

/** The diagnostics of a run. `files` are the paths in the project. */
export function readLog(log: string, files: Iterable<string>): Diagnostic[] {
  const found = parseLatexLog(log, { files, maxPrintLine: 0 })
    .filter((item) => !isNoise(item))
    .map(describe)
  const known = new Map(found.map((item) => [JSON.stringify(item), item]))
  return [...known.values()].slice(0, limit)
}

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

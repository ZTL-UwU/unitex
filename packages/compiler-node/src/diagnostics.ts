import { sep } from "node:path"

import type { Diagnostic } from "@unitex/compiler-api"
import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import type { FileContent, ProjectPath } from "@unitex/project-model"

import { maxPrintLine } from "./environment.ts"
import {
  parseBiberLog,
  parseBibtexLog,
  parseLatexLog,
  parseMakeindexLog,
} from "./latex-log.ts"
import { parseTypstShort } from "./typst-short.ts"

export interface FinishedCommand {
  format: ToolchainManifest["diagnostics"]
  program: string
  code: number
  printed: Uint8Array
  files: ReadonlyMap<ProjectPath, FileContent>
  /** Absolute paths, which no message may show. */
  root: string
  outputFolder: string
  hasPdf: boolean
  /** A file beside the PDF with the same name, such as `.log`. */
  readLog(extension: string): Promise<Uint8Array | null>
}

/** Has an error unless the command succeeded and made a PDF. */
export async function readDiagnostics(
  command: FinishedCommand
): Promise<Diagnostic[]> {
  const { format, code, hasPdf, readLog } = command
  const printed = withoutFolders(command)
  if (format === "typst-short") {
    const items = parseTypstShort(printed, command.files)
    if (!hasError(items) && (code !== 0 || !hasPdf)) {
      items.push(describe(command, printed))
    }
    return items
  }

  const readText = async (extension: string) =>
    new TextDecoder().decode((await readLog(extension)) ?? new Uint8Array())
  const context = { files: [...command.files.keys()], root: command.root }
  const log = await readLog(".log")
  // Tectonic writes no log and prints the errors.
  const items = log
    ? parseLatexLog(log, {
        ...context,
        ...(!isMiktex(log) && { maxPrintLine }),
      })
    : parseLatexLog(printed, context)
  if (hasError(items)) return items
  if (code === 0 && hasPdf) {
    // MakeIndex leaves out what it cannot read, and calls that a success. Its
    // log stays when a document has no index any more.
    if (log && /\.ind\b/.test(new TextDecoder().decode(log))) {
      const left = parseMakeindexLog(await readText(".ilg"), context)
      items.push(...left.map((it) => ({ ...it, severity: "warning" as const })))
    }
    return items
  }

  // TeX is content, so one of the tools beside it failed.
  const [references, index] = await Promise.all([".blg", ".ilg"].map(readText))
  const parseReferences = /This is Biber/.test(references!)
    ? parseBiberLog
    : parseBibtexLog
  items.push(...parseReferences(references!, context))
  items.push(...parseMakeindexLog(index!, context))
  if (!hasError(items)) items.push(describe(command, printed))
  return items
}

const isMiktex = (log: Uint8Array) =>
  /^This is .*MiKTeX/.test(new TextDecoder().decode(log.subarray(0, 200)))

/** What was printed, with the paths of files as they are in the project. */
function withoutFolders({ printed, outputFolder, root }: FinishedCommand) {
  let text = new TextDecoder().decode(printed)
  for (const folder of [outputFolder, root]) {
    text = text.replaceAll(`${folder}${sep}`, "").replaceAll(folder, ".")
  }
  return text
}

/** For when nothing else says what went wrong. */
function describe(
  { program, code }: FinishedCommand,
  printed: string
): Diagnostic {
  // From UnitexLatexmk.pm.
  const refusal = /^unitex: (.+)$/m.exec(printed)?.[1]
  const lines = printed.split(/\r?\n/).filter((line) => line.trim())
  return {
    severity: "error",
    message:
      refusal ??
      (code === 0
        ? `${program} made no PDF`
        : `${program} failed with exit code ${code}`),
    file: null,
    range: null,
    hints: refusal ? [] : lines.slice(-5).map((line) => line.slice(0, 500)),
  }
}

/** The name of the main file would become an option of the compiler. */
export const nameProblem = (path: ProjectPath): Diagnostic => ({
  severity: "error",
  message: `Rename ${path}. Compilers cannot use a main file whose name starts with "-".`,
  file: { in: "project", path },
  range: null,
  hints: [],
})

const hasError = (items: Diagnostic[]) =>
  items.some(({ severity }) => severity === "error")

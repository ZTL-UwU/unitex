import { runBibtex, type BibtexFiles } from "@unitex/bibtex"

import { programOutput } from "./limits.ts"
import { runMakeindex } from "./makeindex.ts"
import * as text from "./text.ts"

export interface Program {
  name: "BibTeX" | "MakeIndex"
  files: BibtexFiles
  args: string[]
}
/** Its worker has the program and begins. Before that, it only waits for it. */
export const started = "started"
export type Result =
  { data: Uint8Array | null; log: string } | { error: string }

/** Only the caller's files go in, and nothing stays between two calls. */
export async function runProgram(
  module: WebAssembly.Module,
  { name, files, args }: Program
): Promise<Result> {
  const isBib = name === "BibTeX"
  try {
    const written = isBib
      ? await runBibtex(module, files, programOutput)
      : await runMakeindex(module, files, ["-q", ...args, "book.idx"])
    return {
      data: written.get(isBib ? "book.bbl" : "book.ind") ?? null,
      log: new TextDecoder().decode(
        written.get(isBib ? "book.blg" : "book.ilg")
      ),
    }
  } catch (error) {
    if (error instanceof RangeError) return { error: text.programOutput(name) }
    return {
      error: /memory|allocation/i.test(String(error))
        ? text.programMemory(name)
        : text.programStopped(name),
    }
  }
}

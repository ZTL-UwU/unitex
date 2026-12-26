import { runBibtex, type BibtexFiles } from "@unitex/bibtex"
import { Store } from "./store.ts"
import { wasi, ProgramExit } from "./wasi.ts"
import * as text from "./text.ts"
import { outputLength } from "./limits.ts"

export interface Program {
  name: "BibTeX" | "MakeIndex"
  files: BibtexFiles
  args: string[]
}
/** Its worker has the program and begins. Before that, it only waits for it. */
export const started = "started"
export type Result =
  { data: Uint8Array | null; log: string } | { error: string }

/** A fresh file system for each index. Only the caller's two inputs go in. */
async function index(module: WebAssembly.Module, { files, args }: Program) {
  const store = new Store(() => {
    throw new RangeError()
  })
  for (const [path, bytes] of files) store.put("/" + path, bytes)
  let left = outputLength
  const host = wasi({
    store,
    args: ["makeindex", "-q", ...args, "book.idx"],
    env: {},
    print: () => {},
    sleep: () => {},
    write(size) {
      left -= size
      if (left < 0) throw new RangeError()
    },
  })
  const { exports } = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: host.imports,
  })
  host.use(exports.memory as WebAssembly.Memory)
  try {
    ;(exports._start as () => void)()
  } catch (error) {
    if (!(error instanceof ProgramExit)) throw error
  }
  return new Map(
    [...store.files("/")].map(([path, file]) => [
      path.slice(1),
      store.bytes(file),
    ])
  )
}

export async function runProgram(
  module: WebAssembly.Module,
  job: Program
): Promise<Result> {
  const bib = job.name === "BibTeX"
  try {
    const files = bib
      ? await runBibtex(module, job.files, outputLength)
      : await index(module, job)
    const data = files.get(bib ? "book.bbl" : "book.ind") ?? null
    const log = new TextDecoder().decode(
      files.get(bib ? "book.blg" : "book.ilg")
    )
    return { data, log }
  } catch (error) {
    if (error instanceof RangeError)
      return { error: text.programOutput(job.name) }
    return {
      error: /memory|allocation/i.test(String(error))
        ? text.programMemory(job.name)
        : text.programStopped(job.name),
    }
  }
}

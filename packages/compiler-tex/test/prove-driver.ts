// Compares sessions of the driver with clean runs. See docs/spikes/N3a-driver.md.
//
//   node prove-driver.ts ENGINE TEXLIVE documents [name...]
//   node prove-driver.ts ENGINE TEXLIVE open FIXTURES BOOK
//   node prove-driver.ts ENGINE TEXLIVE edit FIXTURES BOOK [updates] [seed]
//
// ENGINE has the format, and TEXLIVE the bundle as the server has it.
import {
  closeSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  ContentHash,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"
import create from "@unitex/tex-engine/luatex.mjs"
import { attach, marks } from "@unitex/tex-engine/protocol.mjs"
import { move, source } from "@unitex/tex-engine/sources.mjs"

import { runProgram } from "../src/program.ts"
import { References } from "../src/references.ts"
import { TexSession } from "../src/session.ts"
import { Texlive } from "../src/texlive.ts"
import type { EngineBindings } from "../src/types.ts"
import {
  compareText,
  differences,
  type Files,
  runClean,
  Viewer,
} from "./driver-oracle.ts"
import { documents } from "./prove-documents.ts"

const [engineDir, texliveDir, mode, ...rest] = process.argv.slice(2)
if (!engineDir || !texliveDir || !mode) {
  console.log("SKIP prove-driver: supply the engine, TeX Live and what to do")
  process.exit(0)
}

const read = (path: string) => new Uint8Array(readFileSync(path))
const own = import.meta.dirname
const installed = join(own, "../node_modules/@unitex/tex-engine")
const compiled = (path: string) => new WebAssembly.Module(read(path))
const programs = {
  BibTeX: compiled(join(own, "../../bibtex/assets/bibtex.wasm")),
  MakeIndex: compiled(join(own, "../makeindex/makeindex.wasm")),
}
const texlive = new Texlive(
  readFileSync(join(texliveDir, "version"), "utf8").trim(),
  (hash) => read(join(texliveDir, hash))
)
const lua = new Map([["start.lua", read(join(own, "../src/start.lua"))]])
for (const name of readdirSync(join(installed, "tex")))
  lua.set(name, read(join(installed, "tex", name)))

// Checkpoints go into a file, as they do in the browser.
const place = mkdtempSync(join(tmpdir(), "unitex-prove-"))
const scratch = openSync(join(place, "checkpoints"), "w+")
process.on("exit", () => {
  closeSync(scratch)
  rmSync(place, { recursive: true })
})
const parts = {
  create,
  bindings: { attach, marks, source, move } as EngineBindings,
  wasm: compiled(join(installed, "luatex.wasm")),
  format: read(join(engineDir, "lualatex.fmt")),
  lua,
  texlive,
}
const makeReferences = () =>
  new References(texlive, (job) => runProgram(programs[job.name], job))

/** The time of all runs, also of the clean ones. */
const time = Date.UTC(2026, 11, 29, 12)
let revisions = 0

const contentOf = (path: string, content: string | Uint8Array<ArrayBuffer>) =>
  (typeof content === "string"
    ? { kind: "text", text: content }
    : {
        kind: "binary",
        bytes: content,
        hash: path as ContentHash,
      }) satisfies FileContent

class Bench {
  readonly viewer = new Viewer()
  readonly session: TexSession
  readonly files: Files
  readonly main: string

  constructor(files: Files, main: string) {
    this.files = files
    this.main = main
    this.session = new TexSession(
      {
        parts: {
          ...parts,
          scratch: {
            file: {
              read: (data, { at }) =>
                readSync(scratch, data, 0, data.length, at),
              write: (data, { at }) =>
                writeSync(scratch, data, 0, data.length, at),
              truncate: (length) => ftruncateSync(scratch, length),
            },
            room: 4e9,
          },
        },
        references: makeReferences(),
        texlive,
        heart: { beat() {} } as never,
        now: () => time,
        turn: () => new Promise((resolve) => setImmediate(resolve)),
      },
      {
        files: new Map(
          Array.from(files, ([path, content]) => [
            path as ProjectPath,
            contentOf(path, content),
          ])
        ),
        main: main as ProjectPath,
        timeoutMs: 900_000,
      }
    )
  }

  /** Stops after so many ms, if it is not done by then. */
  async compile(stopAfter?: number) {
    const timer =
      stopAfter && setTimeout(() => this.session.cancel(), stopAfter)
    await this.session.compile(
      { revision: revisions++ },
      () => false,
      (event) => this.viewer.take(event)
    )
    if (timer) clearTimeout(timer)
  }

  update(paths: Iterable<string>) {
    this.session.update(
      Array.from(paths, (path) => ({
        type: "write",
        path: path as ProjectPath,
        content: contentOf(path, this.files.get(path)!),
      }))
    )
  }

  clean = () => runClean(parts, makeReferences(), this.files, this.main, time)
}

/** Fails the script if anything differs. */
function check(name: string, found: readonly string[]) {
  if (found.length > 0) process.exitCode = 1
  console.log(name, found.length > 0 ? found.slice(0, 10) : "no differences")
}

/** Opens a project, exports it, and compares both with a clean run. */
async function open(name: string, files: Files, main: string) {
  const bench = new Bench(files, main)
  const startedAt = performance.now()
  await bench.compile()
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
  const { data } = await bench.session.export(() => false)
  const clean = await bench.clean()
  const found = differences(bench.viewer, clean)
  if (Buffer.compare(data ?? Buffer.of(), clean.pdf ?? Buffer.of()) !== 0)
    found.push("the exported PDF")
  const pages = `${clean.pages.length} pages in ${seconds} s,`
  check(`${name}: ${pages}`, found)
  if (data) console.log(compareText(bench.viewer, clean, data as Uint8Array))
}

/** The files of a book, without what its own runs write. */
function loadBook(fixtures: string, name: string) {
  const { files, main } = JSON.parse(
    readFileSync(join(fixtures, `${name}.json`), "utf8")
  ) as { files: [string, number][]; main: string }
  const data = read(join(fixtures, `${name}.bin`))
  const stem = main.replace(/\.tex$/, "")
  const found: Files = new Map()
  let at = 0
  for (const [path, size] of files) {
    const bytes = data.slice(at, (at += size))
    if (!path.startsWith("/doc/")) continue
    const short = path.slice("/doc/".length)
    if (
      short.startsWith(`${stem}.`) &&
      /\.(?:aux|log|pdf|out|toc|lof|lot|idx|ilg|blg)$/.test(short)
    )
      continue
    let content: string | Uint8Array<ArrayBuffer> = bytes
    if (/\.(?:tex|sty|cls|bib|bst|bbl|cfg|def|clo|ist|txt|ltx)$/.test(path))
      try {
        const options = { fatal: true, ignoreBOM: true }
        content = new TextDecoder("utf-8", options).decode(bytes)
      } catch {
        // It has another encoding.
      }
    found.set(short, content)
  }
  return { files: found, main }
}

interface Edit {
  path: string
  start: number
  end: number
  insert: string
}

/**
 * Divides the edits among so many updates. Most compiles are stopped by the next
 * update, some while they are at work and some before the first page.
 */
async function edit(
  fixtures: string,
  name: string,
  updates: number,
  seed: number
) {
  const { files, main } = loadBook(fixtures, name)
  const edits = JSON.parse(
    readFileSync(join(fixtures, `${name}-edits.json`), "utf8")
  ) as Edit[]
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const bench = new Bench(files, main)
  await bench.compile()
  const ends: Record<string, number> = {}
  let next = 0
  for (let i = 1; i <= updates; i++) {
    const until = Math.round((i * edits.length) / updates)
    const changed = new Set<string>()
    for (; next < until; next++) {
      const { path, start, end, insert } = edits[next]!
      const text = files.get(path) as string
      files.set(path, text.slice(0, start) + insert + text.slice(end))
      changed.add(path)
    }
    bench.update(changed)
    const isLast = i === updates || i === updates >> 1
    await bench.compile(
      isLast || i % 25 === 11 ? undefined : 50 + random() * 4000
    )
    const { end } = bench.viewer
    ends[end] = (ends[end] ?? 0) + 1
    if (isLast)
      check(
        `${name} after ${i} updates:`,
        differences(bench.viewer, await bench.clean())
      )
  }
  console.log(ends)
}

if (mode === "documents") {
  const names = rest.length > 0 ? rest : Object.keys(documents)
  for (const name of names)
    await open(name, new Map(Object.entries(documents[name]!)), "main.tex")
} else {
  const [fixtures, book, updates = "100", seed = "1"] = rest
  if (mode === "open") {
    const { files, main } = loadBook(fixtures!, book!)
    await open(book!, files, main)
  } else await edit(fixtures!, book!, +updates, +seed)
}

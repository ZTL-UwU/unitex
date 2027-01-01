// The driver's session without a browser, with checkpoints in a file as there.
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

import type { EngineParts } from "../src/engine.ts"
import { runProgram } from "../src/program.ts"
import { References } from "../src/references.ts"
import { TexSession } from "../src/session.ts"
import { sha256 } from "../src/sha256.ts"
import { Texlive } from "../src/texlive.ts"
import type { EngineBindings } from "../src/types.ts"
import { type Files, runClean, Viewer } from "./driver-oracle.ts"

const read = (path: string) => new Uint8Array(readFileSync(path))
const own = import.meta.dirname
const installed = join(own, "../node_modules/@unitex/tex-engine")
const compiled = (path: string) => new WebAssembly.Module(read(path))
const programs = {
  BibTeX: compiled(join(own, "../../bibtex/assets/bibtex.wasm")),
  MakeIndex: compiled(join(own, "../makeindex/makeindex.wasm")),
}
const lua = new Map([["start.lua", read(join(own, "../src/start.lua"))]])
lua.set("states.lua", read(join(own, "../src/lua/states.lua")))
for (const name of readdirSync(join(installed, "tex")))
  lua.set(name, read(join(installed, "tex", name)))

/** Checkpoints go into a file, as they do in the browser. */
function openScratch() {
  const place = mkdtempSync(join(tmpdir(), "unitex-session-"))
  const file = openSync(join(place, "checkpoints"), "w+")
  // It lives as long as it is open.
  rmSync(place, { recursive: true })
  return file
}

/** Where the engine and TeX Live are. */
export interface Tools {
  parts: Omit<EngineParts, "onTick" | "scratch">
  makeReferences(): References
}

/** `version` names the manifest in the folder. */
export function loadTools(
  texliveDir: string,
  version: string,
  formatFile: string
): Tools {
  const texlive = new Texlive(version, (hash) => read(join(texliveDir, hash)))
  return {
    parts: {
      create,
      bindings: { attach, marks, source, move } as EngineBindings,
      wasm: compiled(join(installed, "luatex.wasm")),
      format: read(formatFile),
      lua,
      texlive,
    },
    makeReferences: () =>
      new References(texlive, (job) => runProgram(programs[job.name], job)),
  }
}

/** The time of all runs, also of the clean ones. */
const time = Date.UTC(2026, 11, 29, 12)
let revisions = 0

export type Content = string | Uint8Array<ArrayBuffer>

const contentOf = (content: Content) =>
  (typeof content === "string"
    ? { kind: "text", text: content }
    : {
        kind: "binary",
        bytes: content,
        hash: sha256(content) as ContentHash,
      }) satisfies FileContent

/** A session in this thread, and what its viewer shows. */
export class Bench {
  readonly viewer = new Viewer()
  readonly session: TexSession
  readonly files: Files
  readonly main: string
  /** Called whenever the session looks for messages. */
  onTurn: () => void = () => {}
  readonly #tools: Tools
  readonly #scratch = openScratch()

  constructor(
    tools: Tools,
    files: Files,
    main: string,
    {
      room = 4e9,
      memory,
      isSlow,
    }: { room?: number; memory?: number; isSlow?: boolean } = {}
  ) {
    this.#tools = tools
    this.files = files
    this.main = main
    const scratch = this.#scratch
    this.session = new TexSession(
      {
        parts: {
          ...tools.parts,
          scratch: {
            file: {
              read: (data, { at }) =>
                readSync(scratch, data, 0, data.length, at),
              write: (data, { at }) =>
                writeSync(scratch, data, 0, data.length, at),
              truncate: (length) => ftruncateSync(scratch, length),
            },
            room,
            memory,
            isSlow,
          },
        },
        references: tools.makeReferences(),
        texlive: tools.parts.texlive,
        heart: { beat() {} } as never,
        now: () => time,
        turn: () => {
          this.onTurn()
          return new Promise((resolve) => setImmediate(resolve))
        },
      },
      {
        files: new Map(
          Array.from(files, ([path, content]) => [
            path as ProjectPath,
            contentOf(content),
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

  /** Stops what comes next when it looks for messages for this time. */
  cancelAt(turn: number) {
    this.onTurn = () => {
      if (turn-- > 0) return
      this.onTurn = () => {}
      this.session.cancel()
    }
  }

  /** Changes files, or deletes those that are null. */
  change(files: Record<string, Content | null>) {
    for (const [path, content] of Object.entries(files))
      if (content === null) {
        this.files.delete(path)
        const type = "delete"
        this.session.update([{ type, path: path as ProjectPath }])
      } else {
        this.files.set(path, content)
        this.update([path])
      }
  }

  update(paths: Iterable<string>) {
    this.session.update(
      Array.from(paths, (path) => ({
        type: "write",
        path: path as ProjectPath,
        content: contentOf(this.files.get(path)!),
      }))
    )
  }

  clean = () =>
    runClean(
      this.#tools.parts,
      this.#tools.makeReferences(),
      this.files,
      this.main,
      time
    )

  close() {
    closeSync(this.#scratch)
  }
}

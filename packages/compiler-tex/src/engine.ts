import type { Texlive } from "./texlive.ts"
import { TexliveError } from "./texlive.ts"
import { awake } from "./heartbeat.ts"
import {
  checkpointFile,
  checkpointMemory,
  engineMemory,
  outputLength,
  writtenBytes,
  writtenFiles,
} from "./limits.ts"
import { PdfFile } from "./pdf-file.ts"
import { CheckpointRunner, type StepOutcome } from "./runner.ts"
import { mountTexlive, type MountFs } from "./texlive-fs.ts"
import type {
  CheckpointId,
  EngineBindings,
  LiveModule,
  SourceVersion,
  StoreOptions,
} from "./types.ts"

/** Where the project is, and where TeX runs and writes. */
export const folder = "/doc/"
const own = "/unitex/"
const startFile = `${own}start.tex`
const formatPath = "/texmf-dist/web2c/lualatex.fmt"

/** `network`: it needed a file that could not be loaded. */
export type Exceeded = "time" | "memory" | "storage" | "network" | "cancel"

/** Ends the engine from inside a call. */
class Killed extends Error {}

/** Why a run ended before its document. Null if the engine itself crashed. */
export class RunError extends Error {
  readonly exceeded: Exceeded | null
  constructor(exceeded: Exceeded | null, detail: string) {
    super(detail)
    this.exceeded = exceeded
  }
}

/** A project file that the engine cannot follow line by line. */
export class NotLines extends Error {
  readonly path: string
  constructor(path: string) {
    super(path)
    this.path = path
  }
}

export interface EngineParts {
  create: unknown
  bindings: EngineBindings
  wasm: WebAssembly.Module
  format: Uint8Array
  /** Our Lua files and those of the engine, by name. */
  lua: ReadonlyMap<string, Uint8Array>
  texlive: Texlive
  scratch: { file: StoreOptions["file"]; room: number }
  /** Called while the engine is at work. */
  onTick(): void
}

export interface Job {
  main: string
  /** Without a folder and an ending. */
  name: string
  /** What every run takes for the present, in ms. */
  time: number
}

/** How a run has used a file of its folder, as a sum of these. */
const uses = {
  /** It read the file, or missed it, before it wrote it. */
  readFirst: 1,
  written: 2,
  /** It read what it wrote itself. */
  readOwn: 4,
} as const

type Module = LiveModule & {
  FS: LiveModule["FS"] & MountFs & ConstructorParameters<typeof PdfFile>[0]
  wasmMemory: WebAssembly.Memory
}

/** What belongs to a checkpoint besides memory and files. */
interface Extra {
  uses: ReadonlyMap<string, number>
  pdf: number
  output: string
}

/** Nothing but a comment and space, so that it says the same in any catcodes. */
const quoted = (text: string) =>
  `string.char(${new TextEncoder().encode(text).join(",")})`

/**
 * The first lines that TeX reads. The first checkpoint comes after the first line,
 * before anything of the project, so there is always one to go back to. The main
 * file stays as it is, with its own lines.
 */
const startText = (main: string) =>
  [
    String.raw`\relax`,
    // The last moment before LaTeX reads the .aux file.
    String.raw`\AddToHook{begindocument/before}{\directlua{tex.host_wait()}}`,
    String.raw`\AddToHook{begindocument/end}{\directlua{dofile("${own}start.lua")}}`,
    // As a table of characters, because a path can have any.
    String.raw`\csname @@input\endcsname{\directlua{tex.sprint(-2,${quoted(main)})}}`,
    "",
  ].join("\n")

/**
 * LuaTeX with one memory, its files and its checkpoints. It works in this thread
 * and returns now and then, so that the worker can read its messages.
 */
export class Engine {
  readonly runner!: CheckpointRunner
  /** What it printed. */
  output = ""
  /** After an error in the middle of a call. Only a full restore helps. */
  isBroken = false
  /** Its memory cannot be used again. */
  isLost = false
  readonly #module: Module
  readonly #pdf: PdfFile
  readonly #texlive: Texlive
  readonly #startVersion: SourceVersion
  readonly #extras = new Map<CheckpointId, Extra>()
  #uses = new Map<string, number>()
  #exceeded: Exceeded | null = null
  #notLines: string | null = null
  #deadline = Infinity
  #pauseAt = Infinity
  #written = 0
  #files = 0
  #isCancelled: () => boolean = () => false

  constructor(
    parts: EngineParts,
    job: Job,
    project: ReadonlyMap<string, SourceVersion>
  ) {
    const { bindings, texlive, onTick } = parts
    this.#texlive = texlive
    const module = (this.#module = this.#create(parts, job))
    const { FS } = module
    for (const path of ["/usr/bin", folder, own, "/home/user", "/tmp"])
      FS.mkdirTree(path)
    FS.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
    for (const [name, data] of parts.lua) FS.writeFile(own + name, data)
    mountTexlive(FS, texlive, new Map([[formatPath, parts.format]]), job.time)
    this.#pdf = new PdfFile(FS, `${folder}${job.name}.pdf`, () =>
      this.#kill("storage")
    )
    this.#startVersion = bindings.source(
      new TextEncoder().encode(startText(job.main))
    )
    const sources = this.#withStart(project)
    for (const [path, { bytes }] of sources) {
      FS.mkdirTree(path.slice(0, path.lastIndexOf("/")))
      // Shared until someone writes to it: see `#watchFiles`.
      ;(FS.writeFile as (path: string, data: Uint8Array, how: object) => void)(
        path,
        bytes,
        { canOwn: true }
      )
    }
    FS.chdir(folder)
    this.#watchFiles(new Set(Array.from(sources.values(), (v) => v.bytes)))

    const hidden = new Set(
      ["pdf", "log"].map((ending) => `${folder}${job.name}.${ending}`)
    )
    this.runner = new CheckpointRunner(module, bindings, sources, {
      args: [
        "-no-shell-escape",
        "-interaction=nonstopmode",
        "-file-line-error",
        "-progname=lualatex",
        "-fmt=lualatex",
        `-jobname=${job.name}`,
        startFile,
      ],
      savePreamble: true,
      // Only a run that stops early needs what each page read and changed.
      recording: false,
      auxiliary: (path) => path.startsWith(folder) && !hidden.has(path),
      onTick: () => {
        onTick()
        const now = awake()
        if (now > this.#deadline) this.#kill("time")
        if (this.#exceeded) throw new Killed()
        if (now < this.#pauseAt) return false
        // One command that takes long cannot pause, so it has to look by itself.
        if (now > this.#pauseAt + 1000) {
          this.#pauseAt = now - 500
          if (this.#isCancelled()) this.#kill("cancel")
        }
        return true
      },
      store: {
        budgetBytes: checkpointMemory,
        file: parts.scratch.file,
        maxFileBytes: Math.min(checkpointFile, parts.scratch.room),
      },
    })
    const { sourceLine } = module
    module.sourceLine = (fd, ...rest) => {
      try {
        return sourceLine!(fd, ...rest)
      } catch (error) {
        this.#notLines = FS.streams[fd]!.path
        throw error
      }
    }
  }

  #create({ create, wasm }: EngineParts, { time }: Job): Module {
    // All runs of a session have the same time, or they would never settle. The
    // engine also takes the start of its random numbers from it.
    Date.now = () => time
    const print = (line: string) => {
      const room = outputLength - this.output.length
      if (room > 0) this.output += `${line}\n`.slice(0, room)
    }
    const module = (create as (options: object) => Module)({
      thisProgram: "/usr/bin/luahbtex",
      stdin: () => null,
      print,
      printErr: print,
      instantiateWasm: (
        imports: WebAssembly.Imports,
        done: (instance: WebAssembly.Instance, from: WebAssembly.Module) => void
      ) => done(new WebAssembly.Instance(wasm, imports), wasm),
      preRun: [({ ENV }: LiveModule) => Object.assign(ENV, environment)],
    })
    const { wasmMemory: memory } = module
    memory.grow = (pages) => {
      const isTooMuch = memory.buffer.byteLength + pages * 65_536 > engineMemory
      // Emscripten asks for some more at first, and then for what it needs.
      this.#exceeded = isTooMuch ? "memory" : null
      if (isTooMuch) throw new RangeError("Too much memory")
      return WebAssembly.Memory.prototype.grow.call(memory, pages)
    }
    return module
  }

  #kill(why: Exceeded): never {
    this.#exceeded = why
    throw new Killed()
  }

  /** Below the hooks of the runner, which are for its checkpoints. */
  #watchFiles(shared: ReadonlySet<unknown>) {
    const { FS } = this.#module
    const use = (path: string, isWrite: boolean) => {
      const name = nameOf(path)
      if (!name) return
      const old = this.#uses.get(name) ?? 0
      const isOwn = old & uses.written && !(old & uses.readFirst)
      const next = isWrite
        ? uses.written
        : isOwn
          ? uses.readOwn
          : uses.readFirst
      if ((old | next) !== old) this.#uses.set(name, old | next)
    }
    const { open, stat, write, lookupPath } = FS
    // How the C library asks whether a file is there. The answer that it is not
    // also counts, or a new file would change nothing.
    FS.lookupPath = (path, ...rest) => {
      try {
        return lookupPath.call(FS, path, ...rest)
      } catch (error) {
        const name = nameOf(path)
        if (name) {
          use(path, false)
          this.runner?.noteMissing(folder + name)
        }
        throw error
      }
    }
    FS.open = (path, flags, mode) => {
      const isWrite =
        typeof flags === "string" ? !/^rb?$/.test(flags) : (flags & 3) !== 0
      const isRead =
        typeof flags === "string"
          ? /^r|\+/.test(flags)
          : (flags & 3) !== 1 && !(flags & 512)
      if (typeof path === "string") {
        if (isRead) use(path, false)
        if (isWrite) {
          use(path, true)
          if (++this.#files > writtenFiles) this.#kill("storage")
          const { object } = FS.analyzePath(path)
          if (object && shared.has(object.contents)) {
            object.contents = (object.contents as Uint8Array).slice()
          }
        }
      }
      return open.call(FS, path, flags, mode)
    }
    FS.stat = (path, ...rest) => {
      if (typeof path === "string") use(path, false)
      return stat!.call(FS, path, ...rest)
    }
    FS.write = (stream, from, at, length, ...rest) => {
      this.#written += length
      if (this.#written > writtenBytes) this.#kill("storage")
      return write.call(FS, stream, from, at, length, ...rest)
    }
  }

  #withStart(project: ReadonlyMap<string, SourceVersion>) {
    const sources = new Map([[startFile, this.#startVersion]])
    for (const [path, version] of project) sources.set(folder + path, version)
    return sources
  }

  /** The versions of `project` as the runner wants them. */
  sources = (project: ReadonlyMap<string, SourceVersion>) =>
    this.#withStart(project)

  /** To be called when a run begins. */
  begin(timeLimit: number, isCancelled: () => boolean) {
    this.#deadline = awake() + timeLimit
    this.#isCancelled = isCancelled
    this.#exceeded = null
    this.#written = this.#files = 0
  }

  /** Goes back to a checkpoint, with these files instead of its own. */
  restore(id: CheckpointId, sources: ReadonlyMap<string, SourceVersion>) {
    const extra = this.#extras.get(id)!
    this.runner.restore(id, { sources, full: this.isBroken })
    this.isBroken = false
    this.#uses = new Map(extra.uses)
    this.#pdf.length = extra.pdf
    this.output = extra.output
  }

  /**
   * Runs until there is a page or a checkpoint, or for some ms. Throws a
   * `RunError` or a `NotLines`, after which only `restore` helps.
   */
  step(ms: number, options: { save: boolean; savePage: boolean }): StepOutcome {
    this.#pauseAt = awake() + ms
    try {
      const outcome = this.runner.step({
        saveCheckpoints: options.save,
        savePages: options.savePage,
        recordOnTimeline: options.save,
      })
      const { checkpoint } = outcome
      if (checkpoint?.saved) {
        this.#extras.set(checkpoint.id!, {
          uses: new Map(this.#uses),
          pdf: this.#pdf.length,
          output: this.output,
        })
      }
      return outcome
    } catch (error) {
      this.isBroken = true
      throw this.#explain(error)
    } finally {
      this.#pauseAt = Infinity
    }
  }

  #explain(error: unknown): Error {
    const path = this.#notLines
    const detail = String(error)
    this.#notLines = null
    const untracked = /Untracked source stream (.*)/.exec(detail)?.[1]
    const lines = path ?? untracked
    if (lines?.startsWith(folder))
      return new NotLines(lines.slice(folder.length))
    if (error instanceof TexliveError) return new RunError("network", detail)
    const { exceeded } = this
    if (exceeded === "memory" || !exceeded) this.isLost = true
    return new RunError(exceeded, detail)
  }

  get exceeded() {
    return this.#exceeded
  }

  /** Forgets checkpoints that no longer exist. */
  sweep() {
    for (const id of this.#extras.keys())
      if (!this.runner.info(id)) this.#extras.delete(id)
  }

  /** The files that this run has read, or looked for. */
  get read(): Set<string> {
    const found = new Set<string>()
    for (const [path, use] of this.#uses)
      if (use & uses.readFirst) found.add(path)
    return found
  }

  /** What the run wrote. Without files that only mean something inside of it. */
  written(): { files: Map<string, Uint8Array>; inner: Set<string> } {
    const files = new Map<string, Uint8Array>()
    const inner = new Set<string>()
    for (const [path, use] of this.#uses) {
      if (!(use & uses.written)) continue
      const data = this.readFile(folder + path)
      if (data) files.set(path, data)
      if (!(use & uses.readFirst) && use & uses.readOwn) inner.add(path)
    }
    return { files, inner }
  }

  /** From the engine's folder or from TeX Live. */
  readFile(path: string): Uint8Array<ArrayBuffer> | null {
    if (path.startsWith("/texmf-dist/")) return this.#texlive.read(path)
    const { FS } = this.#module
    const { exists, object } = FS.analyzePath(path)
    if (!exists || !FS.isFile(object.mode)) return null
    return FS.readFile(path).slice() as Uint8Array<ArrayBuffer>
  }

  pdf = () => this.#pdf.read()

  dispose() {
    this.runner.dispose()
    this.#extras.clear()
  }
}

/** The path of a file in the project's folder, or null for one elsewhere. */
function nameOf(path: string): string | null {
  if (typeof path !== "string") return null
  if (path.startsWith("/") && !path.startsWith(folder)) return null
  const names: string[] = []
  const inside = path.startsWith("/") ? path.slice(folder.length) : path
  for (const part of inside.split("/")) {
    if (part === "..") names.pop()
    else if (part && part !== ".") names.push(part)
  }
  return names.join("/") || null
}

const root = "/texmf-dist"
const environment = {
  HOME: "/home/user",
  LC_ALL: "C",
  TEXMFCNF: `${root}/web2c`,
  TEXMFDIST: root,
  TEXMFMAIN: root,
  TEXMF: `!!${root}`,
  TEXMFDBS: `!!${root}`,
  TEXMFVAR: "/var/lib/texmf",
  TEXMFCACHE: "/var/lib/texmf",
  TEXFORMATS: `${root}/web2c`,
  openout_any: "a",
  shell_escape: "f",
  // The log is read line by line, so none may be broken.
  max_print_line: "1000000",
}

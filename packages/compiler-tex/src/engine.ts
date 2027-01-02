import type { Texlive } from "./texlive.ts"
import { TexliveError } from "./texlive.ts"
import { awake } from "./heartbeat.ts"
import {
  checkpointFile,
  checkpointMemory,
  engineMemory,
  outputLength,
  privateCheckpointMemory,
  writtenBytes,
  writtenFiles,
} from "./limits.ts"
import { LuaFiles } from "./lua/files.ts"
import { LuaPolicy, type LuaState } from "./lua/policy.ts"
import { parentsOf } from "./fs-tracker.ts"
import { pathInProject } from "./paths.ts"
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
const draftFile = `${own}draft`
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
  /** With slow storage all checkpoints stay in memory. Otherwise only
   * what does not fit in the file stays there. */
  scratch: {
    file: StoreOptions["file"]
    room: number
    memory?: number
    isSlow?: boolean
  }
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
  lua: LuaState
  uses: ReadonlyMap<string, number>
  pdf: number
  output: string
  /** The start of the next line. It can say that TeX has opened a file. */
  line: readonly number[]
  /** Whether the LaTeX kernel has yet to load its Lua code. */
  isKernelNext: boolean
  isDraft: boolean
  isInText: boolean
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
    String.raw`\directlua{dofile("${own}start.lua")}`,
    // The last moment before LaTeX reads the .aux file. The empty item only makes
    // LuaTeX read its list of Type 1 fonts, which has 5 MB. Otherwise it does so
    // at the first page with mathematics, again after each letter.
    String.raw`\AddToHook{begindocument/before}{\directlua{pdf.mapline("+ ")tex.host_wait()}}`,
    // The rest cannot be stopped: see `#tryRun` in session.ts.
    String.raw`\AddToHook{enddocument/afterlastpage}{\directlua{tex.host_wait()}}`,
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
  readonly lua: LuaPolicy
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
  /** The folder of the main file, where TeX runs. It ends with a slash, or is "". */
  readonly home: string
  /** The log and the PDF, which say nothing to the next run. */
  readonly #hidden: ReadonlySet<string>
  readonly #extras = new Map<CheckpointId, Extra>()
  #uses = new Map<string, number>()
  #exceeded: Exceeded | null = null
  #notLines: string | null = null
  #deadline = Infinity
  #pauseAt = Infinity
  #written = 0
  #files = 0
  /** Whether the run writes no PDF, decided when it reaches the text. */
  #isDraft = false
  #isInText = false
  readonly #luaFiles: LuaFiles
  /** The document is at work, and not the host. */
  #isRunning = false
  #isCancelled: () => boolean = () => false

  constructor(
    parts: EngineParts,
    job: Job,
    project: ReadonlyMap<string, SourceVersion>
  ) {
    const { bindings, texlive, onTick } = parts
    this.home = homeOf(job.main)
    const main = job.main.slice(this.home.length)
    this.lua = new LuaPolicy(main)
    this.#texlive = texlive
    const module = (this.#module = this.#create(parts, job))
    const { FS } = module
    for (const path of [
      "/usr/bin",
      folder + this.home,
      own,
      "/home/user",
      "/tmp",
    ])
      FS.mkdirTree(path)
    FS.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
    for (const [name, data] of parts.lua) FS.writeFile(own + name, data)
    const replacements = new Map<string, Uint8Array>([
      [formatPath, parts.format],
    ])
    this.#luaFiles = new LuaFiles(
      replacements,
      (path) => texlive.read(path),
      this.lua
    )
    mountTexlive(FS, texlive, replacements)
    this.#pdf = new PdfFile(FS, `${folder}${this.home}${job.name}.pdf`, () =>
      this.#kill("storage")
    )
    this.#startVersion = bindings.source(
      new TextEncoder().encode(startText(main))
    )
    const sources = this.#withStart(project)
    for (const [path, { bytes }] of sources) {
      FS.mkdirTree(path.slice(0, path.lastIndexOf("/")))
      // Shared until someone writes to it: see `FsTracker`.
      ;(FS.writeFile as (path: string, data: Uint8Array, how: object) => void)(
        path,
        bytes,
        { canOwn: true }
      )
    }
    this.#makeFolders(sources)
    FS.chdir(folder + this.home)
    this.#watchFiles()

    this.#hidden = new Set(
      ["pdf", "log"].map((end) => `${this.home}${job.name}.${end}`)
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
      recording: true,
      trustLua: this.#luaFiles.trust,
      auxiliary: (path) =>
        path.startsWith(folder) && !this.#hidden.has(path.slice(folder.length)),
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
        budgetBytes:
          parts.scratch.memory ??
          (parts.scratch.isSlow ? privateCheckpointMemory : checkpointMemory),
        file: parts.scratch.isSlow ? undefined : parts.scratch.file,
        maxFileBytes: Math.min(checkpointFile, parts.scratch.room),
        foldersOf: this.#foldersOf,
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

  /**
   * TeX writes `parts/one.aux` for `parts/one.tex`, which it also finds in the
   * project's folder. That needs a folder of this name in that of the main file,
   * also for `\include{thesis/one}` in `thesis/main.tex`.
   */
  #makeFolders(sources: ReadonlyMap<string, SourceVersion>) {
    if (!this.home) return
    for (const path of this.#foldersOf(sources)) this.#module.FS.mkdirTree(path)
  }

  /** Without those whose name is that of a file. */
  #foldersOf = (sources: ReadonlyMap<string, SourceVersion>) => {
    const folders = parentsOf(sources)
    if (!this.home) return folders
    const all = new Set(folders)
    const isFree = (path: string): boolean =>
      path.length < folder.length ||
      (!sources.has(path) && isFree(path.slice(0, path.lastIndexOf("/"))))
    for (const path of folders) {
      if (!path.startsWith(folder)) continue
      const near = folder + this.home + path.slice(folder.length)
      if (isFree(near)) all.add(near)
    }
    return all
  }

  #create({ create, wasm }: EngineParts, job: Job): Module {
    const { time } = job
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
      preRun: [({ ENV }: LiveModule) => Object.assign(ENV, environmentOf(job))],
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
  #watchFiles() {
    const { FS } = this.#module
    const use = (path: string, isWrite: boolean) => {
      const name = this.#nameOf(path)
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
    const { open, stat, write, lookupPath, unlink, rename } = FS
    // Lua opens files without a search, which for all others is in
    // `environmentOf`. So what is not in the folder of the main file is looked
    // for in the project's here. The search never comes here with such a name.
    const orFromRoot = <T>(path: string, find: (path: string) => T): T => {
      try {
        return find(path)
      } catch (error) {
        const name = this.home && this.#nameOf(path)
        if (!name || !name.startsWith(this.home)) throw error
        const other = folder + name.slice(this.home.length)
        const isThere = (path: string) => FS.analyzePath(path).exists
        if (isThere(folder + name) || !isThere(other)) throw error
        use(other, false)
        return find(other)
      }
    }
    // How the C library asks whether a file is there. The answer that it is not
    // also counts, or a new file would change nothing.
    FS.lookupPath = (path, ...rest) => {
      try {
        return lookupPath.call(FS, path, ...rest)
      } catch (error) {
        const name = this.#nameOf(path)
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
      if (path === draftFile && !isWrite) this.#isInText = true
      if (typeof path === "string") {
        if (isRead) use(path, false)
        if (isWrite) {
          use(path, true)
          const name = folder + this.#nameOf(path)
          const version = this.runner.sources.get(name)
          if (this.#isRunning && version && !version.byteInput) {
            this.#notLines = name
            throw new Error("A file that is read by lines cannot be written")
          }
          if (this.#isRunning && ++this.#files > writtenFiles)
            this.#kill("storage")
        }
      }
      const find = (path: string) => open.call(FS, path, flags, mode)
      return isWrite ? find(path) : orFromRoot(path, find)
    }
    FS.stat = (path, ...rest) => {
      if (typeof path === "string") use(path, false)
      return orFromRoot(path, (path) => stat!.call(FS, path, ...rest))
    }
    FS.unlink = (path) => {
      use(path, true)
      return unlink.call(FS, path)
    }
    FS.rename = (from, to) => {
      use(from, true)
      use(to, true)
      return rename.call(FS, from, to)
    }
    FS.write = (stream, from, at, length, ...rest) => {
      if (this.#isRunning) this.#written += length
      if (this.#written > writtenBytes) this.#kill("storage")
      return write.call(FS, stream, from, at, length, ...rest)
    }
  }

  /** The path of a file in the project's folder, or null for one elsewhere. */
  #nameOf(path: string): string | null {
    if (typeof path !== "string") return null
    if (!path.startsWith("/")) return pathInProject(path, this.home) || null
    if (!path.startsWith(folder)) return null
    return pathInProject(path.slice(folder.length), "") || null
  }

  #withStart(project: ReadonlyMap<string, SourceVersion>) {
    const sources = new Map([[startFile, this.#startVersion]])
    for (const [path, version] of project) sources.set(folder + path, version)
    return sources
  }

  /** The versions of `project` as the runner wants them. */
  sources = (project: ReadonlyMap<string, SourceVersion>) =>
    this.#withStart(project)

  /**
   * To be called when a run begins, after `restore`. A draft is much quicker with
   * large images, but only a run that has not come to the text can become one.
   */
  begin(timeLimit: number, isCancelled: () => boolean, isDraft = false) {
    this.#deadline = awake() + timeLimit
    this.#isCancelled = isCancelled
    this.#exceeded = null
    this.#written = this.#files = 0
    if (this.#isInText) return
    this.#isDraft = isDraft
    // A document can write to this file and to the Lua files beside it. That only
    // harms its own pages, and going back to a checkpoint also undoes it.
    this.#module.FS.writeFile(draftFile, isDraft ? "1" : "0")
  }

  /** Goes back to a checkpoint, with these files instead of its own. */
  restore(id: CheckpointId, sources: ReadonlyMap<string, SourceVersion>) {
    const extra = this.#extras.get(id)!
    this.#written = 0
    this.#pdf.putInPlace()
    this.runner.restore(id, {
      sources,
      full: this.isBroken,
      keeps: (path) =>
        ((extra.uses.get(path.slice(folder.length)) ?? 0) & uses.written) > 0,
    })
    this.#makeFolders(sources)
    this.isBroken = false
    this.#uses = new Map(extra.uses)
    this.#pdf.length = extra.pdf
    this.lua.state = extra.lua
    this.output = extra.output
    this.#terminal.output = extra.line.slice()
    this.#luaFiles.restore(extra.isKernelNext)
    this.#isDraft = extra.isDraft
    this.#isInText = extra.isInText
  }

  get #terminal() {
    return this.#module.FS.streams[1]!.tty!
  }

  /** Whether the present run has no PDF at its end. */
  get isDrafting() {
    return this.#isDraft
  }

  /** Whether a run from this checkpoint has no PDF at its end. */
  isDraft(id: CheckpointId) {
    const { isDraft, isInText } = this.#extras.get(id)!
    return isDraft && isInText
  }

  /**
   * Runs until there is a page or a checkpoint, or for some ms. Throws a
   * `RunError` or a `NotLines`, after which only `restore` helps.
   */
  step(
    ms: number,
    options: {
      save: boolean
      savePage: boolean
      cursor?: { path: string; line: number }
    }
  ): StepOutcome {
    this.#pauseAt = awake() + ms
    this.#isRunning = true
    try {
      const outcome = this.runner.step({
        saveCheckpoints: options.save,
        savePages: options.savePage,
        cursor: options.cursor,
        saveTicks: !options.cursor,
        recordOnTimeline: options.save,
      })
      // Lua reports it as an error of the document, which then goes on.
      if (outcome.result.reason === "end" && this.#exceeded) throw new Killed()
      const { checkpoint } = outcome
      if (checkpoint?.saved) {
        this.#extras.set(checkpoint.id!, {
          lua: this.lua.state,
          uses: new Map(this.#uses),
          pdf: this.#pdf.length,
          output: this.output,
          line: this.#terminal.output.slice(),
          isKernelNext: this.#luaFiles.kernelNext,
          isDraft: this.#isDraft,
          isInText: this.#isInText,
        })
      }
      return outcome
    } catch (error) {
      this.isBroken = true
      throw this.#explain(error)
    } finally {
      this.#luaFiles.clearModule()
      this.#pauseAt = Infinity
      this.#isRunning = false
    }
  }

  /**
   * The open files of the last step, which saved a checkpoint or not. Throws a
   * `NotLines` if Lua has left one open.
   */
  inputState(id: CheckpointId | undefined) {
    try {
      return this.runner.inputState(id)!
    } catch (error) {
      this.isBroken = true
      throw this.#explain(error)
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
      if (!this.runner.hasCheckpoint(id)) this.#extras.delete(id)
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
      if (!(use & uses.written) || this.#hidden.has(path)) continue
      const data = this.readFile(folder + path)
      if (data) files.set(path, data)
      if (!(use & uses.readFirst) && use & uses.readOwn) inner.add(path)
    }
    return { files, inner }
  }

  /**
   * What the run found in a file of the project's folder, always the same bytes
   * for the same content. Null for one that it wrote itself.
   */
  given(path: string): Uint8Array<ArrayBuffer> | null {
    const name = this.#nameOf(path)
    if (!name || (this.#uses.get(name) ?? 0) & uses.written) return null
    const found = this.runner.sources.get(folder + name)
    return (found?.bytes as Uint8Array<ArrayBuffer> | undefined) ?? null
  }

  /** From the engine's folder or from TeX Live. */
  readFile(path: string): Uint8Array<ArrayBuffer> | null {
    if (path.startsWith("/texmf-dist/")) return this.#texlive.read(path)
    const { FS } = this.#module
    const { exists, object } = FS.analyzePath(path)
    if (!exists || !FS.isFile(object.mode)) return null
    return FS.readFile(path).slice() as Uint8Array<ArrayBuffer>
  }

  /**
   * What the runs write from now on is apart from the PDF of the checkpoints. That
   * is all of a run that the runner does not bring back with a checkpoint, besides
   * what `restore` sets. Returns what puts it back, before the next `restore`.
   */
  takeNewPdf = () => this.#pdf.takeNew()

  /** Null after a draft. */
  pdf = () => (this.#isDraft ? null : this.#pdf.read())

  dispose() {
    this.runner.dispose()
    this.#extras.clear()
  }
}

/** The folder of the main file, with a slash at the end if it has one. */
export const homeOf = (main: string) => main.slice(0, main.lastIndexOf("/") + 1)

/** A document can name its files as seen from the main file, or from the root. */
function environmentOf(job: Job) {
  if (!homeOf(job.main)) return environment
  // The empty place at the end stands for the ones that TeX Live has set.
  const places = `.:${folder.slice(0, -1)}:`
  const names = ["TEXINPUTS", "LUAINPUTS", "OPENTYPEFONTS", "TTFONTS"]
  return {
    ...environment,
    ...Object.fromEntries(names.map((name) => [name, places])),
  }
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

import {
  CompilerError,
  type CommandInfo,
  type CompileEvent,
  type CompileRequest,
  type Diagnostic,
  type ExportResult,
  type PageBox,
  type PageLocation,
  type PageRange,
  type SourceLocation,
} from "@unitex/compiler-api"
import type {
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import { commandsIn, packagesIn } from "./commands.ts"
import { readLog, says } from "./diagnostics.ts"
import {
  Engine,
  type EngineParts,
  folder,
  NotLines,
  RunError,
  type Exceeded,
} from "./engine.ts"
import { awake, type Heart } from "./heartbeat.ts"
import { Jumps } from "./jumps.ts"
import { maxRuns, share } from "./limits.ts"
import type { OpenInput } from "./messages.ts"
import { batch, Pages } from "./pages.ts"
import { isDraft, isOver, savesPage, startOf } from "./plan.ts"
import type { References } from "./references.ts"
import type { StepOutcome } from "./runner.ts"
import type { Texlive } from "./texlive.ts"
import * as text from "./text.ts"
import type { SourceVersion } from "./types.ts"

/** How long the engine works in ms before the worker reads its messages. */
const slice = 20
/** The pages in view if nobody says which. */
const firstPages: PageRange = { first: 0, last: 2 }
/** How long pages out of view wait for others in ms. */
const patience = 250
const commandFiles = 400

/** TeX reads these line by line, so that an edit keeps what is before it. */
const isLines = (path: string) => /\.(?:tex|ltx|tikz|pgf)$/i.test(path)
const isFont = (path: string) => /\.(?:otf|ttf|ttc|pfb|enc|map)$/i.test(path)
/** The run found a mistake in an auxiliary file, which it wrote itself. */
const auxError = /^(?:\.\/)?[^\n:]*\.aux:\d+: /m
/** TeX gave up. Its auxiliary files are not complete then. */
const fatal =
  /^!? *==> Fatal error occurred|^!? ?Emergency stop|^\(That makes 100 errors|: Emergency stop|job aborted/m

export interface SessionTools {
  parts: Omit<EngineParts, "onTick">
  references: References
  texlive: Texlive
  heart: Heart
  /** The real time in ms. The engine changes `Date.now`. */
  now(): number
  /** Lets the worker read its messages. */
  turn(): Promise<void>
}

/** A run that ended, and what it left. */
interface Finished {
  /** What it wrote, by the path in the project's folder. */
  written: Map<string, Uint8Array>
  /** What it needed of the files that were there before it. */
  read: ReadonlySet<string>
  log: string
  pages: number
  /** It did not get to the end of the document, for this reason. */
  failure: { exceeded: Exceeded | null } | null
  isFatal: boolean
  /** It made no PDF. */
  isDraft: boolean
}

/** A document on its way to the point where nothing changes any more. */
interface Build {
  /** Auxiliary files for the next run, by their path in the project's folder. */
  inputs: Map<string, SourceVersion>
  last: Finished | null
  /** Nothing that `last` has read is different now. */
  isCurrent: boolean
}

interface Work {
  /** Null for an export, which shows nothing. */
  request: CompileRequest | null
  /** Nothing has changed, so somebody asked for the same once more. */
  isRepeated: boolean
  signal: () => boolean
  startedAt: number
  emit(event: CompileEvent): void
  hasPreview: boolean
  sentAt: number
}

class Cancelled extends Error {}

/** One project in the engine. */
export class TexSession {
  readonly #tools: SessionTools
  readonly #main: ProjectPath
  readonly #name: string
  readonly #timeoutMs: number
  readonly #files = new Map<ProjectPath, FileContent>()
  readonly #versions = new Map<string, SourceVersion>()
  /** Text files that TeX does not read line by line. */
  readonly #notLines = new Set<string>()
  readonly #pages: Pages
  readonly #build: Build = { inputs: new Map(), last: null, isCurrent: false }
  #time: number
  #engine: Engine | null = null
  /** The engine has not begun yet. */
  #isNew = false
  #pending: FileChange[] = []
  #revision = -1
  #isCancelled = false
  #hasFonts = true
  #sentLog = ""
  #jumps: Jumps | null = null
  readonly #packages = new Map<string, Map<string, CommandInfo>>()

  constructor(tools: SessionTools, { files, main, timeoutMs }: OpenInput) {
    this.#tools = tools
    this.#main = main
    this.#name = main
      .slice(main.lastIndexOf("/") + 1)
      .replace(/(?<=.)\.[^.]*$/, "")
    this.#timeoutMs = timeoutMs
    this.#time = tools.now()
    const { texlive } = tools
    this.#pages = new Pages({
      read: (path) =>
        path.startsWith("/texmf-dist/")
          ? texlive.read(path)
          : (this.#engine?.readFile(
              path.startsWith("/") ? path : folder + path
            ) ?? null),
      search: (name) => texlive.search(name, "/texmf-dist/fonts/"),
    })
    for (const [path, content] of files) this.#write(path, content)
  }

  // What the page asks for.

  update(changes: FileChange[]) {
    this.#pending.push(...changes)
  }

  /** Gets the engine ready before anybody compiles. */
  prepare() {
    if (this.#engine || !this.#files.has(this.#main)) return
    try {
      const engine = this.#start()
      engine.begin(this.#timeoutMs * share, () => false)
      engine.step(Infinity, { save: true, savePage: true })
      this.#isNew = false
    } catch {
      // The compile meets the same problem and says so.
      this.#drop()
    }
  }

  async compile(
    request: CompileRequest,
    signal: () => boolean,
    emit: Work["emit"]
  ): Promise<void> {
    const { revision } = request
    this.#isCancelled = false
    this.#revision = revision
    const isRepeated = this.#pending.length === 0
    this.#apply(this.#pending.splice(0))
    if (request.fullPreview) this.#pages.startAgain()
    const work: Work = {
      request,
      isRepeated,
      signal,
      startedAt: awake(),
      emit,
      hasPreview: false,
      sentAt: awake(),
    }
    emit({ type: "progress", stage: "running" })
    try {
      const items = await this.#settle(this.#build, work)
      await this.#showRest(work)
      const { log = "" } = this.#build.last ?? {}
      if (log !== this.#sentLog && log) emit({ type: "log", text: log })
      this.#sentLog = log
      emit({ type: "diagnostics", items })
      emit({ type: "done", revision, ok: !items.some(isError) })
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error
      emit({ type: "cancelled", revision })
    } finally {
      this.#tools.heart.beat("idle")
    }
  }

  /**
   * The document once more from its first line, in one go. It begins with the
   * auxiliary files of the build, and has more runs only if they change.
   */
  async export(signal: () => boolean): Promise<ExportResult> {
    this.#isCancelled = false
    const { last, isCurrent, inputs } = this.#build
    const isSettled = isCurrent && last && !last.failure && !last.isFatal
    const build: Build = {
      inputs: new Map(isSettled ? inputs : []),
      last: null,
      isCurrent: false,
    }
    const work: Work = {
      request: null,
      isRepeated: true,
      signal,
      startedAt: awake(),
      emit: () => {},
      hasPreview: false,
      sentAt: 0,
    }
    try {
      const diagnostics = await this.#settle(build, work)
      const data = build.last?.failure ? null : (this.#engine?.pdf() ?? null)
      return { revision: this.#revision, data, diagnostics }
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error
      const detail = "The export was cancelled"
      throw new CompilerError({ reason: "cancelled", detail })
    } finally {
      this.#tools.heart.beat("idle")
    }
  }

  cancel() {
    this.#isCancelled = true
  }

  sourceToPage = (location: SourceLocation): PageBox[] =>
    this.#findJumps().sourceToPage(location)
  pageToSource = (location: PageLocation): SourceLocation | null =>
    this.#findJumps().pageToSource(location)

  #findJumps(): Jumps {
    return (this.#jumps ??= new Jumps({
      pages: this.#pages.all,
      texts: this.#pages.texts,
      pathOf: (name) => {
        const path = name.slice(folder.length) as ProjectPath
        return name.startsWith(folder) && this.#files.has(path) ? path : null
      },
      text: (path) => {
        const content = this.#files.get(path)
        return content?.kind === "text" ? content.text : undefined
      },
    }))
  }

  commands(): CommandInfo[] {
    const found = new Map<string, CommandInfo>()
    const log = this.#build.last?.log ?? ""
    for (const path of packagesIn(log).slice(0, commandFiles)) {
      let own = this.#packages.get(path)
      if (!own) {
        own = new Map()
        this.#packages.set(path, own)
        const data = this.#tools.texlive.read(path)
        commandsIn(new TextDecoder().decode(data ?? undefined), own)
      }
      for (const [name, info] of own) found.set(name, info)
    }
    for (const content of this.#files.values())
      if (content.kind === "text") commandsIn(content.text, found)
    return [...found.values()]
  }

  // Files.

  #write(path: ProjectPath, content: FileContent) {
    this.#files.set(path, content)
    const bytes =
      content.kind === "text"
        ? new TextEncoder().encode(content.text)
        : content.bytes
    const lines =
      content.kind === "text" && isLines(path) && !this.#notLines.has(path)
    this.#versions.set(path, this.#version(bytes, lines))
  }

  #version = (bytes: Uint8Array, lines = false): SourceVersion =>
    lines
      ? this.#tools.parts.bindings.source(bytes)
      : { byteInput: true, bytes, starts: [] }

  #apply(changes: FileChange[]) {
    const last = new Map(changes.map((change) => [change.path, change]))
    for (const [path, change] of last) {
      const old = this.#files.get(path)
      if (change.type === "delete") {
        if (!old) continue
        this.#files.delete(path)
        this.#versions.delete(path)
      } else {
        if (old && isSame(old, change.content)) continue
        this.#write(path, change.content)
      }
      if (isFont(path)) this.#hasFonts = false
      if (this.#build.last?.read.has(path)) this.#build.isCurrent = false
      this.#jumps = null
    }
    // A day later, the document has another date.
    const now = this.#tools.now()
    if (new Date(now).toDateString() !== new Date(this.#time).toDateString()) {
      this.#time = now
      this.#build.isCurrent = false
      this.#drop()
    }
  }

  /** Whether a file of the project is one that its own runs write. */
  #isOutput(path: string) {
    const rest = path.startsWith(`${this.#name}.`)
      ? path.slice(this.#name.length + 1)
      : ""
    return /^(?:aux|log|pdf|out|toc|lof|lot|nav|snm|vrb|bcf|idx|ilg|blg|run\.xml|synctex(?:\.gz)?|fls|fdb_latexmk)$/.test(
      rest
    )
  }

  /** What the next run finds in its folder. */
  #inputs({ inputs }: Build): Map<string, SourceVersion> {
    const all = new Map<string, SourceVersion>()
    for (const [path, version] of this.#versions)
      if (!this.#isOutput(path)) all.set(path, version)
    for (const [path, version] of inputs) all.set(path, version)
    return all
  }

  // Runs.

  #start(build = this.#build): Engine {
    this.#drop()
    const { parts, heart } = this.#tools
    this.#engine = new Engine(
      { ...parts, onTick: () => heart.beat("works") },
      { main: this.#main, name: this.#name, time: this.#time },
      this.#inputs(build)
    )
    this.#isNew = true
    return this.#engine
  }

  #drop() {
    this.#engine?.dispose()
    this.#engine = null
  }

  async #turn() {
    this.#tools.heart.beat("works")
    await this.#tools.turn()
    if (this.#isCancelled) throw new Cancelled()
  }

  /**
   * Runs the document, BibTeX and MakeIndex until no file changes that a run has
   * read. Returns what there is to say about it.
   */
  async #settle(build: Build, work: Work): Promise<Diagnostic[]> {
    if (!this.#files.has(this.#main))
      return [says("error", text.noMainFile(this.#main))]
    let hasDropped = false
    for (let count = 1; ; count++) {
      await this.#turn()
      if (!build.isCurrent || !build.last) {
        build.isCurrent = false
        build.last = await this.#run(build, work)
        build.isCurrent = true
      }
      const { last } = build
      const items = this.#diagnose(last)
      if (last.failure) {
        // The same again would only take as long, unless the network is back.
        build.isCurrent = last.failure.exceeded !== "network"
        return items
      }
      if (last.isFatal) return items
      if (auxError.test(last.log) && !hasDropped && build.inputs.size > 0) {
        // Another version of the document wrote them, with other packages.
        hasDropped = true
        build.inputs.clear()
        build.isCurrent = false
        continue
      }

      const project = new Map(
        Array.from(this.#versions, ([path, { bytes }]) => [path, bytes])
      )
      this.#tools.heart.beat("loads")
      const { made, diagnostics } = await this.#tools.references.update(
        {
          main: this.#main,
          name: this.#name,
          project,
          written: last.written,
          log: last.log,
        },
        () => this.#isCancelled,
        // While someone types, not again with each word.
        count === 1 && work.isRepeated
      )
      await this.#turn()
      build.isCurrent = !this.#takeOver(build, last, made)
      if (build.isCurrent && last.isDraft && this.#pages.needsPdf) {
        build.isCurrent = false
        continue
      }
      if (build.isCurrent) return [...diagnostics, ...items].slice(0, 500)
      if (count >= maxRuns) {
        // The next compile need not go on, or it would do so for ever.
        build.isCurrent = true
        const warning = says("warning", text.unsettled)
        return [warning, ...diagnostics, ...items].slice(0, 500)
      }
    }
  }

  /** Puts what a run wrote before the next one. True if that will differ. */
  #takeOver(
    { inputs }: Build,
    { written, read }: Finished,
    made: ReadonlyMap<string, Uint8Array | null>
  ): boolean {
    const next = new Map<string, Uint8Array | null>([...written, ...made])
    let isDifferent = false
    for (const [path, data] of next) {
      const old = inputs.get(path)
      const own = this.#isOutput(path) ? undefined : this.#versions.get(path)
      const now = old ?? own
      if (data === null) {
        if (!old) continue
        inputs.delete(path)
      } else {
        if (now && isEqual(now.bytes, data)) continue
        inputs.set(path, this.#version(data))
      }
      if (read.has(path)) isDifferent = true
    }
    return isDifferent
  }

  /** From the last checkpoint that is still right to the end of the document. */
  async #run(build: Build, work: Work): Promise<Finished> {
    for (;;) {
      try {
        return await this.#tryRun(build, work)
      } catch (error) {
        if (!(error instanceof NotLines)) throw error
        const path = error.path as ProjectPath
        const content = this.#files.get(path)
        if (!content || this.#notLines.has(path)) throw error
        this.#notLines.add(path)
        this.#write(path, content)
      }
    }
  }

  async #tryRun(build: Build, work: Work): Promise<Finished> {
    const isShown = work.request !== null
    const inputs = this.#inputs(build)
    if (this.#engine?.isLost) this.#drop()
    let engine = this.#engine ?? this.#start(build)
    const { root } = engine.runner
    const isFirst = build.inputs.size === 0 && !this.#hasEarlierPages
    const drafts = isShown && isDraft(isFirst, this.#pages.needsPdf)
    let id = isShown
      ? startOf(
          engine.runner,
          engine.sources(inputs),
          (id) => drafts || !engine.isDraft(id)
        )
      : root !== null &&
          engine.runner.canStartFrom(root, engine.sources(inputs))
        ? root
        : null
    if (id === null && !this.#isNew) engine = this.#start(build)
    const left = work.startedAt + this.#timeoutMs * share - awake()
    if (this.#isNew) {
      // It was made with the files as they were then.
      id = null
      if (!isSameFiles(engine.runner.sources, engine.sources(inputs)))
        engine = this.#start(build)
    }
    this.#isNew = false
    if (id !== null) engine.restore(id, engine.sources(inputs))
    engine.begin(Math.max(left, 1000), work.signal, drafts)
    let failure: Finished["failure"] = null
    let pages = 0
    try {
      if (id !== null) {
        pages = engine.runner.info(id)!.pageNumber
        if (isShown) engine.runner.cutTimeline(id)
      }
      if (isShown) {
        this.#pages.begin(pages)
        this.#jumps = null
        // The fonts of the project are in the engine's files now.
        if (!this.#hasFonts) this.#pages.forgetFonts()
        this.#hasFonts = true
      }
      for (;;) {
        const outcome = engine.step(slice, {
          save: isShown,
          savePage: savesPage(pages + 1, isFirst),
        })
        for (const page of outcome.pages) {
          pages = page.number
          if (isShown) this.#pages.add(page, outcome.pageLines ?? new Map())
        }
        if (isOver(outcome)) break
        if (isShown) await this.#showSome(work, outcome)
        await this.#turn()
      }
    } catch (error) {
      if (!(error instanceof RunError)) throw error
      if (error.exceeded === "cancel") throw new Cancelled()
      failure = { exceeded: error.exceeded }
      if (error.exceeded === null) engine.output += `\n${error.message}\n`
    }
    engine.sweep()
    const log = this.#readLog(engine)
    const isFatal = failure !== null || fatal.test(log)
    if (isShown) {
      await this.#pages.end(
        isFatal && this.#pages.count > pages,
        engine.isDrafting && !isFatal,
        () => (failure ? null : engine.pdf())
      )
    }
    // Files that only this run itself has read are none for the next one.
    const { files, inner } = engine.written()
    for (const path of inner) {
      files.delete(path)
      build.inputs.delete(path)
    }
    return {
      written: files,
      read: engine.read,
      log,
      pages,
      failure,
      isFatal,
      isDraft: engine.isDrafting,
    }
  }

  /** A run before this one has shown pages, so its end is near. */
  get #hasEarlierPages() {
    return this.#build.last !== null
  }

  #readLog(engine: Engine): string {
    const data = engine.isBroken
      ? null
      : engine.readFile(`${folder}${this.#name}.log`)
    return data ? new TextDecoder().decode(data) : engine.output
  }

  #diagnose({ log, failure, written, isFatal }: Finished): Diagnostic[] {
    const items = readLog(log, this.#files.keys())
    // Also if the project has a .bbl, because that can be old.
    if (written.has(`${this.#name}.bcf`))
      items.push(says("warning", text.needsBibliography("Biber")))
    const why = failure && this.#limit(failure.exceeded)
    if (why) items.unshift(says("error", why))
    else if ((failure || isFatal) && !items.some(isError))
      items.unshift(says("error", text.stopped))
    return items
  }

  /** What ended the run, if it was not the document. */
  #limit(exceeded: Exceeded | null): string | null {
    switch (exceeded) {
      case "time":
        return text.outOfTime(Math.round((this.#timeoutMs * share) / 1000))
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

  // What the page gets.

  /**
   * Sends pages during a run. The first preview of a compile says that the pages
   * in view are done, because the page then stops this one for newer text.
   */
  async #showSome(work: Work, { pages }: StepOutcome) {
    if (pages.length === 0) return
    const { viewport: view = firstPages, fullPreview } = work.request!
    const isEmpty = !this.#hasEarlierPages || fullPreview
    const isPast = this.#pages.reached > view.last
    if (!work.hasPreview && !isEmpty && !isPast) return
    const isInView = this.#pages.reached <= view.last + 1
    const isDue =
      this.#pages.waiting >= batch || awake() - work.sentAt > patience
    if (work.hasPreview && !isInView && !isDue) return
    const output = await this.#pages.next(view, false)
    if (output) this.#send(work, output)
    else if (!work.hasPreview && isPast && !isEmpty)
      this.#send(work, this.#pages.nothingNew(false))
  }

  async #showRest(work: Work) {
    const { viewport: view = firstPages } = work.request!
    for (;;) {
      const output = await this.#pages.next(view, true)
      if (!output) break
      this.#send(work, output)
      await this.#turn()
    }
    if (!work.hasPreview) this.#send(work, this.#pages.nothingNew(true))
  }

  #send(work: Work, output: ReturnType<Pages["nothingNew"]>) {
    work.hasPreview = true
    work.sentAt = awake()
    const { revision } = work.request!
    work.emit({ type: "preview", revision, output })
  }
}

const isError = ({ severity }: Diagnostic) => severity === "error"

const isSame = (a: FileContent, b: FileContent) =>
  a.kind === "text"
    ? b.kind === "text" && a.text === b.text
    : b.kind === "binary" && a.hash === b.hash

const isEqual = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i])

const isSameFiles = (
  a: ReadonlyMap<string, SourceVersion>,
  b: ReadonlyMap<string, SourceVersion>
) => a.size === b.size && [...a].every(([path, file]) => b.get(path) === file)

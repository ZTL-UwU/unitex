import {
  CompilerError,
  type CommandInfo,
  type CompileEvent,
  type CompileRequest,
  type Diagnostic,
  type ExportResult,
  type PageBox,
  type PageLocation,
  type SourceLocation,
} from "@unitex/compiler-api"
import type { FileChange, ProjectPath } from "@unitex/project-model"

import {
  type Build,
  doubt,
  type Finished,
  newBuild,
  takeOver,
} from "./build.ts"
import { commandsIn, packagesIn } from "./commands.ts"
import { prepareParagraph } from "./cursor.ts"
import { diagnose, says } from "./diagnostics.ts"
import {
  Engine,
  type EngineParts,
  folder,
  homeOf,
  NotLines,
  RunError,
} from "./engine.ts"
import { awake, type Heart } from "./heartbeat.ts"
import { Jumps } from "./jumps.ts"
import { LiveEdits } from "./live.ts"
import { maxRuns, share } from "./limits.ts"
import type { OpenInput } from "./messages.ts"
import { Pages } from "./pages.ts"
import { isDraft, isOver, savesPage, startOf } from "./plan.ts"
import { ProjectFiles } from "./project-files.ts"
import type { References } from "./references.ts"
import { Publication } from "./publication.ts"
import type { Texlive } from "./texlive.ts"
import * as text from "./text.ts"
import type { SourceVersion } from "./types.ts"

/** How long the engine works in ms before the worker reads its messages. */
const slice = 20
const commandFiles = 400
/** Time in ms for the next letter to come before work that cannot be stopped. */
export const typing = { atStop: 150, inBook: 1000, atEnd: 300 }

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

interface Work {
  /** Null for an export, which shows nothing. */
  request: CompileRequest | null
  /** Nothing has changed, so somebody asked for the same once more. */
  isRepeated: boolean
  signal: () => boolean
  startedAt: number
  emit(event: CompileEvent): void
  show: Publication | null
  /** It has waited for the next letter before the end of the document. */
  hasWaited: boolean
}

class Cancelled extends Error {}

/** One project in the engine. */
export class TexSession {
  readonly #tools: SessionTools
  readonly #main: ProjectPath
  readonly #name: string
  readonly #timeoutMs: number
  readonly #project: ProjectFiles
  readonly #pages: Pages
  readonly #build = newBuild()
  readonly #live = new LiveEdits()
  readonly stats = this.#live.stats
  #wake?: () => void
  #preparation = 0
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
  /** Those of TeX Live, which are a few examples. */
  readonly #images = new Map<string, Uint8Array<ArrayBuffer>>()

  constructor(tools: SessionTools, { files, main, timeoutMs }: OpenInput) {
    this.#tools = tools
    this.#main = main
    this.#name = main
      .slice(main.lastIndexOf("/") + 1)
      .replace(/(?<=.)\.[^.]*$/, "")
    this.#project = new ProjectFiles(
      homeOf(main) + this.#name,
      tools.parts.bindings.source,
      files
    )
    this.#timeoutMs = timeoutMs
    this.#time = tools.now()
    const { texlive } = tools
    this.#pages = new Pages({
      read: (path) =>
        path.startsWith("/texmf-dist/")
          ? texlive.read(path)
          : (this.#engine?.readFile(path) ?? null),
      search: (name) => texlive.search(name, "/texmf-dist/fonts/"),
      image: (path) => {
        if (!path.startsWith("/texmf-dist/"))
          return this.#engine?.given(path) ?? null
        const data = this.#images.get(path) ?? texlive.read(path)
        if (data) this.#images.set(path, data)
        return data
      },
    })
  }

  // What the page asks for.

  update(changes: FileChange[]) {
    this.#preparation++
    this.#pending.push(...changes)
  }

  /** Gets the engine ready before anybody compiles. */
  prepare() {
    if (this.#engine || !this.#project.files.has(this.#main)) return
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

  prepareAt = ({ path, line }: SourceLocation) =>
    this.#prepare(folder + path, line)

  /** Goes back before the next letter comes, unless somebody asks for more. */
  async #returnToCursor() {
    const { place } = this.#live
    const token = this.#preparation
    await this.#tools.turn()
    if (!place || this.#preparation !== token) return
    // The document would run to its end without coming to any other place.
    if (this.#live.pageOf(place.path, place.line))
      await this.#prepare(place.path, place.line)
  }

  async #prepare(path: string, line: number) {
    const engine = this.#engine
    const { last, isCurrent } = this.#build
    if (
      !engine ||
      engine.isLost ||
      !isCurrent ||
      !last ||
      last.isFatal ||
      this.#pending.length
    )
      return
    const token = ++this.#preparation
    this.#live.moveTo(engine, path, line)
    await prepareParagraph(
      engine,
      path,
      line,
      last.isDraft,
      this.#tools.turn,
      () => this.#preparation !== token
    )
  }

  async compile(
    request: CompileRequest,
    signal: () => boolean,
    emit: Work["emit"]
  ): Promise<void> {
    const { revision } = request
    this.#preparation++
    this.#isCancelled = false
    this.#revision = revision
    const isRepeated = this.#pending.length === 0
    this.#apply(this.#pending.splice(0))
    const work: Work = {
      request,
      isRepeated,
      signal,
      startedAt: awake(),
      emit,
      show: new Publication(this.#pages, request, emit, () => this.#turn()),
      hasWaited: isRepeated,
    }
    emit({ type: "progress", stage: "running" })
    try {
      const items = await this.#settle(this.#build, work)
      await work.show!.flush(true)
      const { log = "" } = this.#build.last ?? {}
      if (log !== this.#sentLog && log) emit({ type: "log", text: log })
      this.#sentLog = log
      emit({ type: "diagnostics", items })
      emit({ type: "done", revision, ok: !items.some(isError) })
      void this.#returnToCursor()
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
    this.#preparation++
    this.#isCancelled = false
    const { last, isCurrent, inputs } = this.#build
    const isSettled = isCurrent && last && !last.failure && !last.isFatal
    const build = newBuild(isSettled ? inputs : [])
    const work: Work = {
      request: null,
      isRepeated: true,
      signal,
      startedAt: awake(),
      emit: () => {},
      show: null,
      hasWaited: true,
    }
    // The checkpoints stay for the next edit, and need the PDF they were made with.
    const putBack = this.#engine?.takeNewPdf()
    try {
      const diagnostics = await this.#settle(build, work)
      const data = build.last?.failure ? null : (this.#engine?.pdf() ?? null)
      return { revision: this.#revision, data, diagnostics }
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error
      const detail = "The export was cancelled"
      throw new CompilerError({ reason: "cancelled", detail })
    } finally {
      putBack?.()
      this.#tools.heart.beat("idle")
    }
  }

  cancel() {
    this.#isCancelled = true
    this.#wake?.()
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
        return name.startsWith(folder) && this.#project.files.has(path)
          ? path
          : null
      },
      text: (path) => {
        const content = this.#project.files.get(path)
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
    for (const content of this.#project.files.values())
      if (content.kind === "text") commandsIn(content.text, found)
    return [...found.values()]
  }

  // Files.

  #apply(changes: FileChange[]) {
    const { last } = this.#build
    const changed = this.#project.apply(changes)
    if (changed.length > 0) doubt(this.#build)
    if (last?.isFatal && changed.some((path) => !last.read.has(path))) {
      // Only BibTeX or MakeIndex has read it, and made what stopped the document.
      this.#build.inputs.clear()
      this.#build.isCurrent = false
    }
    for (const path of changed) {
      if (isFont(path)) this.#hasFonts = false
      if (last?.read.has(path)) this.#build.isCurrent = false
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

  // Runs.

  #start(build = this.#build): Engine {
    this.#drop()
    const { parts, heart } = this.#tools
    this.#engine = new Engine(
      { ...parts, onTick: () => heart.beat("works") },
      { main: this.#main, name: this.#name, time: this.#time },
      this.#project.inputs(build.inputs)
    )
    this.#isNew = true
    return this.#engine
  }

  #drop() {
    this.#live.reset()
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
    if (!this.#project.files.has(this.#main))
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
      const items = diagnose(
        last,
        this.#project.files.keys(),
        { home: homeOf(this.#main), name: this.#name },
        this.#timeoutMs
      )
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

      this.#tools.heart.beat("loads")
      const { made, diagnostics } = await this.#tools.references.update(
        {
          main: this.#main,
          name: this.#name,
          project: this.#project.bytes(),
          written: last.written,
          log: last.log,
        },
        () => this.#isCancelled,
        // While someone types, not again with each word.
        count === 1 && work.isRepeated
      )
      await this.#turn()
      build.isCurrent = !takeOver(build, last, made, this.#project.input)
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

  /** From the last checkpoint that is still right to the end of the document. */
  async #run(build: Build, work: Work): Promise<Finished> {
    for (;;) {
      try {
        return await this.#tryRun(build, work)
      } catch (error) {
        if (!(error instanceof NotLines)) throw error
        if (!this.#project.readWhole(error.path as ProjectPath)) throw error
      }
    }
  }

  async #tryRun(build: Build, work: Work): Promise<Finished> {
    const isShown = work.request !== null
    const inputs = this.#project.inputs(build.inputs)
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
    const view = work.request?.viewport
    if (view && id !== null && this.#live.kept && !work.request?.fullPreview) {
      try {
        const preview = await this.#live.kept.preview(
          engine,
          engine.sources(inputs),
          view,
          engine.runner.info(id)!.pageNumber,
          this.#pages,
          () => this.#turn()
        )
        if (preview) {
          this.#live.stats.jumps++
          this.#jumps = null
          work.show!.send(preview)
          await this.#turn()
        }
      } catch (error) {
        if (error instanceof Cancelled) throw error
        if (engine.isLost) {
          engine = this.#start(build)
          this.#isNew = false
          id = null
        }
      }
    }
    // The preview has run a part of the document, which can make folders.
    if (
      id !== null &&
      !engine.runner.canStartFrom(id, engine.sources(inputs))
    ) {
      engine = this.#start(build)
      this.#isNew = false
      id = null
    }
    if (id !== null) engine.restore(id, engine.sources(inputs))
    engine.begin(Math.max(left, 1000), work.signal, drafts)
    let failure: Finished["failure"] = null
    let pages = 0
    try {
      if (id !== null) {
        pages = engine.runner.info(id)!.pageNumber
        if (isShown) engine.runner.cutTimeline(id, this.#live.reserve(pages))
      }
      if (isShown) {
        this.#pages.begin(pages)
        this.#live.begin(engine, pages)
        this.#jumps = null
        // The fonts of the project are in the engine's files now.
        if (!this.#hasFonts) this.#pages.forgetFonts()
        this.#hasFonts = true
      }
      for (;;) {
        const outcome = engine.step(slice, {
          save: isShown,
          savePage: savesPage(pages + 1, isFirst, this.#live.focus),
        })
        const { result } = outcome
        for (const page of outcome.pages) {
          pages = page.number
          if (isShown) this.#pages.add(page, outcome.pageLines ?? new Map())
        }
        if (outcome.pages.length && !isOver(outcome))
          await work.show?.reached(this.#live.focus, !this.#hasEarlierPages)
        const kept = isShown
          ? this.#live.observe(
              engine,
              outcome,
              this.#pages,
              this.#project.files.keys()
            )
          : null
        if (isOver(outcome)) break
        if (kept) {
          this.#jumps = null
          work.emit({ type: "diagnostics", items: kept })
          // Checking a long suffix can undo the benefit of the stop: the
          // next letter has to restore everything those pages changed.
          // Give the writer a second, unless the view needs the final PDF.
          const long = this.#pages.count - pages > 24
          const wait = long && !(await this.#pages.waitsForPdf(work.show!.view))
          await this.#pause(work, wait ? typing.inBook : typing.atStop)
        }
        // After the last page, LuaTeX needs a tenth of a second in one go. That is
        // too long for a letter to wait.
        const isNearEnd = pages > 0 && result.reasons.includes("explicit")
        if (isNearEnd && !work.hasWaited) {
          work.hasWaited = true
          // The letter itself may only be in the PDF, which comes at the end.
          if (!(await this.#pages.waitsForPdf(work.show!.view)))
            await this.#pause(work, typing.atEnd)
        }
        await this.#turn()
      }
    } catch (error) {
      if (!(error instanceof RunError)) throw error
      if (error.exceeded === "cancel") throw new Cancelled()
      failure = { exceeded: error.exceeded }
      if (error.exceeded === null) engine.output += `\n${error.message}\n`
    } finally {
      // A new edit normally cancels the compile. Discard host snapshots
      // for pruned checkpoints even when TeX never reaches the end.
      engine.sweep()
    }
    const log = this.#readLog(engine)
    const isFatal = failure !== null || fatal.test(log)
    if (isShown) {
      this.#live.finish(engine, pages, isFatal)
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
      : engine.readFile(`${folder}${engine.home}${this.#name}.log`)
    return data ? new TextDecoder().decode(data) : engine.output
  }

  // Wait with the engine where it is. Cancellation wakes it immediately.
  async #pause(work: Work, ms: number) {
    await work.show!.flush(false)
    await this.#turn()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      this.#wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.#wake = undefined
    await this.#turn()
  }
}

const isError = ({ severity }: Diagnostic) => severity === "error"

const isSameFiles = (
  a: ReadonlyMap<string, SourceVersion>,
  b: ReadonlyMap<string, SourceVersion>
) => a.size === b.size && [...a].every(([path, file]) => b.get(path) === file)

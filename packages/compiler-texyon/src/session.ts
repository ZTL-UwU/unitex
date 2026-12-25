import {
  CompilerError,
  type CommandInfo,
  type CompileEvent,
  type CompileRequest,
  type Diagnostic,
  type ExportResult,
  type PageBox,
  type PageImage,
  type PageLocation,
  type PageRange,
  type SourceLocation,
} from "@unitex/compiler-api"
import type {
  Bytes,
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import {
  Bibliography,
  retryMs,
  type BibliographyTools,
  type ProjectFiles,
} from "./bibliography.ts"
import { convertDiagnostics } from "./diagnostics.ts"
import type { CompileResult, Engine, PackageState } from "./engine.ts"
import { hooksFor, readHooks, withoutHooks } from "./hooks.ts"
import { MarkedText } from "./marked-text.ts"
import { isIncomplete } from "./missing-text.ts"
import { Pages } from "./pages.ts"
import * as text from "./text.ts"

export interface SessionTools extends BibliographyTools {
  startEngine(main: string): Promise<{ engine: Engine; packages: PackageState }>
  /** `performance.now` and `setTimeout`, which tests replace. */
  now(): number
  wait(ms: number): Promise<void>
  /** Resolves when the index has loaded or has failed to. */
  packagesReady(): Promise<unknown>
}

/** How long typing has to stop before the pages out of view are typeset. */
const pauseMs = 1500
/** A document whose rest takes less than this is done in one go. */
const quickMs = 100
/** How long pages that are there already wait for their references. */
const holdMs = 1000
/** LaTeX rarely needs more than three passes, and some documents never settle. */
const maxRounds = 5

/** Its identity tells the engine to forget what it read. No project has one. */
const freshName = "unitex:fresh"

const filecontents =
  /\\begin\s*\{filecontents(\*?)\}.*?\\end\{filecontents\1\}/gs

/** `cancel` was called. */
class Stopped extends Error {}

interface Run {
  files: ProjectFiles
  viewport: PageRange
  scale: number
  full: boolean
  /** Whether to give newer text the chance to come first. */
  patient: boolean
  emit(event: CompileEvent): void
  /** Resolves once `cancel` is called. */
  stopped: Promise<void>
  isStopped: boolean
  /** Whether the viewer knows that this compile can be stopped. */
  isShown: boolean
  /** Whether the engine had to go back to the beginning at the end. */
  isNudged: boolean
  stop(): void
}

type EngineFiles = Record<string, string | Bytes>

/**
 * One project in one engine, inside the worker. It keeps the files itself, so
 * that it can start another engine if this one breaks.
 */
export class TexyonSession {
  readonly #main: ProjectPath
  readonly #job: string
  readonly #tools: SessionTools
  readonly #bibliography: Bibliography
  readonly #pages = new Pages()
  readonly #texts = new Map<ProjectPath, MarkedText>()
  readonly #encoded = new WeakMap<FileContent, Bytes>()
  /** What stands before the first line of the main file. */
  #hooks = ""
  #files: ProjectFiles

  #engine: Engine | null = null
  #packages: PackageState = { index: "none", unread: new Set() }
  #startedAt = 0
  #forgotAt = 0
  /** What the engine was last given. */
  #given: EngineFiles = {}
  /** Which files there were then, and what LaTeX wrote into others. */
  #layout: string | null = null
  #fresh = new Uint8Array(1)
  #day = ""

  #run: Run | null = null
  /** Settles when `#run` is over. Nothing else may use the engine meanwhile. */
  #busy: Promise<unknown> = Promise.resolve()
  /** The files of the latest compile, for `export`. */
  #compiled: { revision: number; files: ProjectFiles } | null = null
  #result: CompileResult | null = null
  #incomplete = false
  #diagnostics: Diagnostic[] = []
  /** Whether references were settled in the last whole pass. */
  #settled = false
  /** The `.aux` files that would not settle. */
  #hopeless: string | null = null
  /** How long everything after the pages in view took last time. */
  #restMs = Infinity
  /** How long the last build from the beginning took. */
  #wholeMs = Infinity
  #viewport: PageRange = { first: 0, last: 0 }
  #scale = 1
  #caret: SourceLocation | null = null
  #prepares = 0

  constructor(
    files: ReadonlyMap<ProjectPath, FileContent>,
    main: ProjectPath,
    tools: SessionTools
  ) {
    this.#files = files
    this.#main = main
    this.#job = main
      .split("/")
      .at(-1)!
      .replace(/\.[^.]*$/, "")
    this.#tools = tools
    this.#bibliography = new Bibliography(tools)
  }

  /** Resolves once the engine can typeset. */
  async start() {
    await this.#startEngine()
  }

  update(changes: FileChange[]) {
    const files = new Map(this.#files)
    for (const change of changes) {
      if (change.type === "delete") files.delete(change.path)
      else {
        const before = files.get(change.path)
        const { content } = change
        // The same object, because the engine compares images by identity.
        const isSame =
          before?.kind === "binary" &&
          content.kind === "binary" &&
          before.hash === content.hash
        if (!isSame) files.set(change.path, content)
      }
    }
    this.#files = files
  }

  cancel() {
    this.#run?.stop()
  }

  // Compiling

  /** Rejects if the engine cannot go on. */
  async compile(
    request: CompileRequest,
    emit: (event: CompileEvent) => void
  ): Promise<void> {
    const { revision, viewport, scale } = request
    this.#viewport = viewport ?? { first: 0, last: 0 }
    this.#scale = scale ?? this.#scale
    this.#compiled = { revision, files: this.#files }
    const run = this.#start(request.fullPreview === true, emit)
    run.patient = viewport !== undefined
    try {
      emit({ type: "progress", stage: "running" })
      await this.#exclusively(run, () => this.#build(run))
      const ok = !this.#diagnostics.some(({ severity }) => severity === "error")
      emit({ type: "done", revision, ok })
    } catch (error) {
      if (!(error instanceof Stopped)) throw error
      emit({ type: "cancelled", revision })
    }
    if (this.#caret && run.isNudged) void this.#prepareNow(this.#caret)
  }

  #start(full: boolean, emit: Run["emit"]): Run {
    const stop = signal()
    const run: Run = {
      files: this.#files,
      viewport: this.#viewport,
      scale: this.#scale,
      full: full || this.#pages.isEmpty,
      patient: false,
      emit,
      stopped: stop.promise,
      isStopped: false,
      isNudged: false,
      isShown: false,
      stop() {
        run.isStopped = true
        stop.resolve()
      },
    }
    this.#run = run
    return run
  }

  /** Waits for the engine, and starts a new one if it breaks. */
  async #exclusively<T>(run: Run, work: () => Promise<T>): Promise<T> {
    const before = this.#busy
    const over = signal()
    this.#busy = over.promise
    try {
      await before
      this.#checkStopped(run)
      try {
        return await work()
      } catch (error) {
        if (error instanceof Stopped) throw error
        await this.#startEngine()
        this.#checkStopped(run)
        return await work()
      }
    } finally {
      this.#run = null
      over.resolve()
    }
  }

  #checkStopped(run: Run) {
    if (run.isStopped) throw new Stopped()
  }

  async #startEngine() {
    const broken = this.#engine
    this.#engine = null
    void broken?.close().catch(() => {})
    const { engine, packages } = await this.#tools.startEngine(this.#main)
    this.#engine = engine
    this.#startedAt = Date.now()
    this.#packages = packages
    this.#given = {}
    this.#layout = null
    this.#result = null
    this.#pages.startEngine()
  }

  async #build(run: Run): Promise<void> {
    if (run.files.get(this.#main)?.kind !== "text") {
      this.#diagnostics = [problem(text.noMainFile(this.#main))]
      run.emit({ type: "diagnostics", items: this.#diagnostics })
      return
    }

    const hadPages = !this.#pages.isEmpty
    const started = this.#tools.now()
    const isWhole = await this.#typeset(run)
    const firstMs = this.#tools.now() - started
    if (isWhole) this.#wholeMs = firstMs

    const showAt = this.#tools.now() + this.#holdFor(hadPages, isWhole)
    let isShown = false
    /** Between two steps of the engine, which cannot be interrupted. */
    const step = async () => {
      this.#checkStopped(run)
      const isLate = this.#tools.now() >= showAt && !this.#isDone()
      if (isShown || !isLate) return
      isShown = true
      await this.#show(run, false)
      this.#reportNewErrors(run)
    }
    // Right after a build from the beginning, hardly anyone is typing yet.
    const isQuick = this.#wholeMs < (isWhole ? holdMs : quickMs)
    let pausedMs = 0
    const pause = async () => {
      await step()
      if (!isShown || !run.patient || isQuick) return
      const from = this.#tools.now()
      await Promise.race([run.stopped, this.#tools.wait(pauseMs)])
      pausedMs += this.#tools.now() - from
      this.#checkStopped(run)
    }

    const restStarted = this.#tools.now()
    if (this.#result!.tailPending) await pause()
    await this.#finishTail(async () => {
      await step()
      if (isShown) await this.#show(run, false)
    })
    // From here on, pages wait until their references are right.
    for (let round = 0; await this.#settle(run, round); round++) {
      if (round === 0) await pause()
      await this.#typeset(run)
      await this.#finishTail(step)
    }
    this.#checkStopped(run)
    this.#restMs = this.#tools.now() - restStarted - pausedMs

    this.#diagnostics = this.#currentDiagnostics(run)
    await this.#show(run, true)
    const log = withoutHooks(this.#result!.preview.log)
    if (log.length > 0) run.emit({ type: "log", text: log.join("\n") + "\n" })
    run.emit({ type: "diagnostics", items: this.#diagnostics })
  }

  /**
   * How long to go on before the first preview. Pages that the user sees should
   * not lose their numbers for a moment. In a new or long document, something
   * at once is better.
   */
  #holdFor(hadPages: boolean, isWhole: boolean): number {
    if (!hadPages) return 0
    if (isWhole) return this.#wholeMs < holdMs ? holdMs : 0
    return this.#restMs < quickMs ? quickMs : 0
  }

  /** Whether nothing is left to do after the pages in view. */
  #isDone(): boolean {
    const result = this.#result!
    if (result.tailPending) return false
    const report = readHooks(result.preview.diagnostics)
    return !report || report.settled
  }

  async #finishTail(step: () => Promise<void>) {
    while (this.#result!.tailPending) {
      await step()
      const next = await this.#engine!.continueTail()
      if (!next) return
      this.#take(next)
    }
  }

  /** Changes what LaTeX reads, if another pass is needed. */
  async #settle(run: Run, round: number): Promise<boolean> {
    const result = this.#result!
    const report = result.aborted ? null : readHooks(result.preview.diagnostics)
    // The end of the document was not reached, so there is nothing to compare.
    if (!report) return false
    const isNew = await this.#bibliography.update(
      report.bibliography,
      run.files,
      this.#job
    )
    this.#settled = report.settled && !isNew
    if (this.#settled) this.#hopeless = null
    if (this.#settled || this.#hopeless === report.state) return false
    if (round === maxRounds - 1) {
      this.#hopeless = report.state
      return false
    }
    run.isNudged = this.#nudge(run.files)
    return run.isNudged
  }

  /** Makes the engine read the `.aux` files again. */
  #nudge(files: ProjectFiles): boolean {
    const begin = /^(?:[^%\n]|\\%)*?(?=\\begin\s*\{document\})/m
    const paths = [
      this.#main,
      ...Array.from(files.keys()).filter((path) => path.endsWith(".tex")),
    ]
    for (const path of paths) {
      const text = this.#texts.get(path)
      const match = text && begin.exec(text.text)
      if (!match) continue
      text.toggle(match.index + match[0].length)
      return true
    }
    return false
  }

  /** Returns whether the engine started from the beginning. */
  async #typeset(run: Run): Promise<boolean> {
    const { viewport, scale } = run
    if (this.#shouldForget()) this.#fresh = new Uint8Array(1)
    if (this.#shouldLoadPackages()) await this.#startEngine()
    let isWhole = this.#result === null
    for (;;) {
      const files = this.#engineFiles(run.files)
      isWhole ||= this.#restarts(files)
      this.#given = files
      // The `.aux` files are gone too.
      if (isWhole) this.#settled = false
      const result = await this.#engine!.compile(
        files,
        [viewport.first, viewport.last],
        scale
      )
      this.#take(result)
      if (!result.provisional) return isWhole
      // Perhaps a file is missing only because the index is still loading.
      if (this.#result!.preview.pages.length > 0 && !hasError(result)) {
        await this.#show(run, false)
      }
      run.emit({ type: "progress", stage: "loading" })
      await Promise.race([this.#tools.packagesReady(), run.stopped])
      this.#checkStopped(run)
      run.emit({ type: "progress", stage: "running" })
      this.#fresh = new Uint8Array(1)
    }
  }

  /** The engine remembers for good what it could not read, and the date. */
  #shouldForget(): boolean {
    const { index, unread } = this.#packages
    const day = new Date().toDateString()
    const isNewDay = this.#day !== "" && this.#day !== day
    this.#day = day
    if (unread.size === 0 || index !== "ready") return isNewDay
    if (Date.now() - this.#forgotAt < retryMs) return isNewDay
    this.#forgotAt = Date.now()
    unread.clear()
    return true
  }

  /** An engine asks for the index only once. */
  #shouldLoadPackages(): boolean {
    return (
      this.#packages.index === "unreachable" &&
      this.#diagnostics.some(({ missing }) => missing?.kind === "package") &&
      Date.now() - this.#startedAt > retryMs
    )
  }

  /** The engine starts again if an image changed, or `#fresh`. */
  #restarts(files: EngineFiles): boolean {
    return Object.entries(files).some(
      ([path, content]) =>
        typeof content !== "string" && this.#given[path] !== content
    )
  }

  #engineFiles(files: ProjectFiles): EngineFiles {
    for (const path of this.#texts.keys()) {
      if (files.get(path)?.kind !== "text") this.#texts.delete(path)
    }
    const result: EngineFiles = {}
    this.#hooks = hooksFor(files.keys())
    for (const [path, content] of files) {
      // LaTeX would read these instead of the ones it writes itself.
      if (isAuxiliary(path, this.#job)) continue
      if (content.kind === "binary") {
        result[path] = content.bytes
        continue
      }
      if (isTwin(path, files) || isGraphic(path)) {
        result[path] = this.#encode(content)
        continue
      }
      const known = this.#texts.get(path)
      if (known) known.replace(content.text)
      else this.#texts.set(path, new MarkedText(content.text))
      const { marked } = this.#texts.get(path)!
      result[path] = path === this.#main ? this.#hooks + marked : marked
    }
    result[`${this.#job}.bbl`] = this.#bibliography.text(files, this.#job)

    // It would go on reading a file that is gone, and not look again for one
    // that was missing. And LaTeX does not write over what it wrote before.
    const written = Array.from(this.#texts.values()).flatMap(
      ({ text }) => text.match(filecontents) ?? []
    )
    const layout = JSON.stringify([Object.keys(result).sort(), written])
    if (this.#layout !== null && this.#layout !== layout) {
      this.#fresh = new Uint8Array(1)
    }
    this.#layout = layout
    result[freshName] = this.#fresh
    return result
  }

  #encode(content: FileContent & { kind: "text" }): Bytes {
    let bytes = this.#encoded.get(content)
    if (!bytes) {
      bytes = new TextEncoder().encode(content.text)
      this.#encoded.set(content, bytes)
    }
    return bytes
  }

  #take(result: CompileResult) {
    this.#result = result
    this.#pages.add(result.rasters)
    this.#incomplete = isIncomplete(result.messages)
  }

  async #show(run: Run, complete: boolean) {
    const { pages } = this.#result!.preview
    const undrawn = this.#pages.missingImages(
      pages,
      run.viewport,
      run.scale,
      run.full
    )
    if (undrawn.length > 0) {
      this.#pages.add(await this.#engine!.raster(undrawn, run.scale))
      this.#checkStopped(run)
    }
    const { full } = run
    const taken = this.#pages.take(pages, full, complete)
    if (!full && !complete && run.isShown && taken.length === 0) return
    run.full = false
    run.isShown = true
    run.emit({
      type: "preview",
      revision: this.#compiled!.revision,
      output: {
        kind: "bitmap-pages",
        full,
        complete,
        incomplete: this.#incomplete,
        pageCount: pages.length,
        pages: taken,
      },
    })
  }

  // Diagnostics

  /**
   * Before the end is reached, the engine's list lacks everything after the
   * pages in view. So only errors that were not there before are worth an early
   * message, next to the old list.
   */
  #reportNewErrors(run: Run) {
    const known = new Set(this.#diagnostics.map((item) => JSON.stringify(item)))
    const added = this.#currentDiagnostics(run).filter(
      (item) => item.severity === "error" && !known.has(JSON.stringify(item))
    )
    if (added.length === 0) return
    const items = [...added, ...this.#diagnostics]
    run.emit({ type: "diagnostics", items })
  }

  #currentDiagnostics(run: Run): Diagnostic[] {
    const { preview, aborted, tailPending } = this.#result!
    const prefix = (path: string, line: number) =>
      path === this.#main && line === 1 ? this.#hooks : ""
    const lineOf = (path: string, line: number) =>
      this.#texts.get(path as ProjectPath)?.line(line) ?? null
    const items = convertDiagnostics(preview.diagnostics, {
      log: preview.log,
      isInProject: (path) => run.files.has(path as ProjectPath),
      lineOf: (path, line) => {
        const found = lineOf(path, line)
        return found && prefix(path, line) + found.text
      },
      columnOf: (path, line, column) => {
        const own = column - prefix(path, line).length
        const added = lineOf(path, line)?.added ?? []
        return own - added.filter((at) => at + 1 < own).length
      },
      packages: this.#packages.unread.size
        ? "unreachable"
        : this.#packages.index,
      references: this.#settled
        ? "settled"
        : readHooks(preview.diagnostics)
          ? "changing"
          : "unknown",
    })
    items.push(...(tailPending ? [] : this.#bibliography.diagnostics))
    if (aborted && !items.some(({ severity }) => severity === "error")) {
      items.unshift(problem(text.stopped))
    }
    return items
  }

  // Everything else

  async export(): Promise<ExportResult> {
    const compiled = this.#compiled
    if (!compiled) throw new Error("Nothing was compiled yet")
    const { revision, files } = compiled
    const run = this.#start(false, () => {})
    run.files = files
    try {
      return await this.#exclusively(run, async () => {
        const data = await this.#export(run)
        return { revision, data, diagnostics: this.#diagnostics }
      })
    } catch (error) {
      if (!(error instanceof Stopped)) throw error
      throw new CompilerError({ reason: "cancelled", detail: "Stopped" })
    }
  }

  async #export(run: Run): Promise<Bytes | null> {
    if (run.files.get(this.#main)?.kind !== "text") return null
    // The engine's own passes do not run BibTeX.
    let round = 0
    do {
      await this.#typeset(run)
      await this.#finishTail(async () => this.#checkStopped(run))
    } while (await this.#settle(run, round++))
    this.#diagnostics = this.#currentDiagnostics(run)
    if (this.#result!.aborted) return null
    try {
      const { pdf, result } = await this.#engine!.exportPdf()
      this.#take(result)
      this.#checkStopped(run)
      this.#diagnostics = this.#currentDiagnostics(run)
      return pdf
    } catch (error) {
      if (error instanceof Stopped || isBroken(error)) throw error
      const problems = [...this.#diagnostics, problem(text.noPdf, error)]
      this.#diagnostics = problems
      return null
    }
  }

  async sourceToPage({ path, line }: SourceLocation): Promise<PageBox[]> {
    if (!this.#result || !this.#compiled!.files.has(path)) return []
    const located = await this.#engine!.forwardSearch(path, line)
    if (!located) return []
    const boxes = located.boxes.length > 0 ? located.boxes : [located.rect]
    return boxes.map((box) => ({
      page: box.pageIndex,
      x: box.hBp,
      // TeX measures from the baseline.
      y: box.vBp - box.heightBp,
      width: Math.max(0, box.widthBp),
      height: Math.max(0, box.heightBp + box.depthBp),
    }))
  }

  async pageToSource(location: PageLocation): Promise<SourceLocation | null> {
    const { page, x, y } = location
    if (!this.#result?.preview.pages[page]) return null
    const spot = await this.#engine!.backwardSearch(page, x, y)
    const path = spot?.path as ProjectPath | undefined
    if (!path || !this.#compiled!.files.has(path)) return null
    return { path, line: spot!.line }
  }

  async commands(): Promise<CommandInfo[]> {
    if (!this.#result) return []
    const commands = await this.#engine!.commands()
    return (
      commands
        // The others are for the inside of packages, or cannot be typed.
        .filter(({ name }) => /^(?:[A-Za-z]+\*?|[!-/:-@[-`{-~])$/.test(name))
        .map(({ name, arity, optional }) => ({
          name,
          args: arity,
          optionalFirst: optional,
        }))
    )
  }

  async drawPages(pages: number[], scale: number): Promise<PageImage[]> {
    const known = this.#result?.preview.pages ?? []
    const wanted = pages.filter((page) => page < known.length)
    if (wanted.length === 0) return []
    // The first build starts before the viewer knows how large a page is. What
    // it still shows should be as sharp as this.
    if (this.#run) this.#run.scale = scale
    const drawn = await this.#engine!.raster(wanted, scale)
    return drawn.map(({ index, version, scale, bitmap }) => ({
      page: index,
      version: this.#pages.version({ version }),
      scale,
      bitmap,
    }))
  }

  /** See `MarkedText`: the engine typesets from the caret and stays there. */
  async prepare(location: SourceLocation): Promise<void> {
    this.#caret = location
    await this.#prepareNow(location)
  }

  async #prepareNow({ path, line }: SourceLocation) {
    const ticket = ++this.#prepares
    // Compiles go first, and only the last caret counts.
    do await this.#busy
    while (this.#run)
    if (ticket !== this.#prepares || !this.#result) return
    const files = this.#compiled!.files
    const text = this.#texts.get(path)
    const offset = text?.endOfLine(line) ?? null
    if (!text || offset === null || this.#files !== files) return
    if (this.#result.aborted || this.#wholeMs < quickMs) return

    const over = signal()
    this.#busy = over.promise
    try {
      const engine = this.#engine!
      const place = await engine.forwardSearch(path, line)
      if (this.#run) return
      const { first, last } = this.#viewport
      const page = place?.rect.pageIndex
      text.toggle(offset)
      this.#given = this.#engineFiles(files)
      const result = await engine.compile(
        this.#given,
        page === undefined ? [first, last] : [page, page],
        this.#scale
      )
      this.#take(result)
    } catch {
      // The next compile finds out by itself, and starts another engine.
    } finally {
      over.resolve()
    }
  }
}

function problem(message: string, cause?: unknown): Diagnostic {
  const hints = cause instanceof Error ? [cause.message] : []
  return { severity: "error", message, file: null, range: null, hints }
}

/** After one of these the engine answers nothing any more. */
export const isBroken = (error: unknown) =>
  /unreachable|out of bounds|session failed|not running|indirect call|out of memory|Maximum call stack/.test(
    String(error)
  )

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>((resolver) => (resolve = resolver))
  return { promise, resolve }
}

const hasError = ({ preview }: CompileResult) =>
  preview.diagnostics.some(({ severity }) => severity === "error")

const jobFiles =
  /^\.(?:aux|toc|lof|lot|out|nav|snm|vrb|log|bcf|run\.xml|blg|idx|ilg|glo|fls|fdb_latexmk)$/

function isAuxiliary(path: string, job: string): boolean {
  if (path.endsWith(".aux") || path === `${job}.bbl`) return true
  return path.startsWith(`${job}.`) && jobFiles.test(path.slice(job.length))
}

/** The engine takes `notes` for `notes.tex`, and refuses two of the same. */
function isTwin(path: string, files: ProjectFiles): boolean {
  const name = path.split("/").at(-1)!
  return !name.includes(".") && files.has(`${path}.tex` as ProjectPath)
}

/** Without bytes above 127, these count as text. As text, they break the engine. */
const isGraphic = (path: string) =>
  /\.(?:pdf|png|jpe?g|jp2|bmp|e?ps|mps|pf[ab]|[ot]tf)$/i.test(path)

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
import {
  Jumps,
  type SourceUnit,
} from "@unitex/compiler-api/display-list/driver"
import type {
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import { commandsIn, packagesIn } from "./commands.ts"
import {
  buildFolder,
  projectFolder,
  type Core,
  type CoreDiagnostic,
  type CoreEvent,
  type LayoutEvent,
  type UnitEvent,
} from "./core.ts"
import { liveDiagnostics, readLog, says } from "./diagnostics.ts"
import { hasNewReferences } from "./edited-references.ts"
import { killed, type Exceeded } from "./engine.ts"
import { awake, type Heart, type Watch } from "./heartbeat.ts"
import type { OpenInput, PassRequest, PassResponse } from "./messages.ts"
import { Pages } from "./pages.ts"
import type { PdfLinks } from "./pdf-links.ts"
import type { Processes } from "./processes.ts"
import { release, StorageFull, type Store } from "./store.ts"
import { applyChanges, type Known } from "./sync.ts"
import * as text from "./text.ts"

/** The core waits so long for more edits before it starts a full run. */
const debounce = 300
/** After so much work of the core, a run that an edit needs has started. */
const quiet = debounce + 60
/** What two turns of the core can be apart. A longer time is no work. */
const turnTime = 50
/** What a unit can take before the whole document is typeset instead. */
const unitLimit = 6000
/** A full run goes on this long after a cancel, because a compile may follow. */
const grace = 1000
/** How long an engine gets ready in ms before the worker reads its messages. */
const slice = 10
/** How long an edit waits in ms for the layout of a run that has all its pages. */
const layoutLimit = 1000
/** How much of the time for a compile the full runs can take. */
const share = 0.9
const exportPath = `${buildFolder}/export.pdf`
const commandFiles = 400

/** Between two tries to load BibTeX or MakeIndex in ms, while someone types. */
const retryTime = 30_000
/** The run found a mistake in an auxiliary file, which it wrote itself. */
const auxError = /^\/w\/build\/.*\.aux:\d+: /m

/** Files that a document reads while it starts, besides its own text. */
const isStyle = (path: string) =>
  /\.(?:sty|cls|clo|def|cfg|ldf|fd|lua)$/i.test(path)
const isFont = (path: string) => /\.(?:otf|ttf|ttc|pfb|enc|map)$/i.test(path)
/** What the core can follow, if the document reads it. */
const isTex = (path: string) => /\.(?:tex|ltx)$/i.test(path)

export interface SessionTools {
  store: Store
  /** Which files the worker with the full runs has. */
  known: Known
  core: Core
  processes: Processes
  search(name: string): string | null
  toPasses(message: PassRequest): void
  /** Hears whether the other worker gets on. */
  watch: Watch
  /** Asks for another one, which comes with `replacePasses`. */
  onStuck(): void
  /** Tells the page that this one does. */
  heart: Heart
  /** Lets the worker read its messages. */
  turn(): Promise<void>
}

interface Compile {
  request: CompileRequest
  changes: FileChange[] | null
  emit(event: CompileEvent): void
  /** Resolves after the last event. */
  end(): void
  hasPreview: boolean
  /** The diagnostics as they were sent. */
  shown: string | null
  startedAt: number
}
interface Export {
  resolve(result: ExportResult): void
  reject(error: CompilerError): void
  /** The core's number for it, once it knows about it. */
  id: number | null
  startedAt: number
}

/** A file as the session remembers it. Only the store has images. */
type ProjectFile =
  | Extract<FileContent, { kind: "text" }>
  | Pick<Extract<FileContent, { kind: "binary" }>, "kind" | "hash">

/**
 * One project in realtime-tex. The core works whenever it is asked for events, so
 * everything happens in one loop, step by step. Messages only leave a note for it:
 * a browser can run them in the middle of a call, while it waits for a file.
 */
export class RtexSession {
  readonly #tools: SessionTools
  readonly #files = new Map<ProjectPath, ProjectFile>()
  readonly #main: ProjectPath
  readonly #timeoutMs: number
  readonly #pages: Pages

  #isLooping = false
  #isGuarding = false
  #isActiveUntil = 0
  readonly #responses: PassResponse[] = []
  /** Something else that the loop has to do first. */
  readonly #tasks: (() => void | Promise<void>)[] = []

  #pending: FileChange[] = []
  #compile: Compile | null = null
  /** The run whose first pages come before it ends, and those pages. */
  #opening: { id: number; lists: Uint8Array<ArrayBuffer>[] | null } | null =
    null
  /** Until then, edits wait for the first layout, which is about to come. */
  #heldUntil = -Infinity
  #isCancelled = false
  #revision = -1
  #export: Export | null = null

  #isOpen = false
  /** Units that an edit changed, with the edit and the revision after it. */
  readonly #waiting = new Map<
    number,
    { edit: number; revision: number; since: number }
  >()
  /** A layout is on its way, or will be. */
  #expectsLayout = false
  /** One was asked for since the latest run began, which cannot have it all. */
  #isRequested = false
  #editedAt = 0
  /** When the latest full run began. */
  #passedAt = -Infinity
  /** The run that ends next was stopped for an edit. */
  #isOutdated = false
  /** How long the core has worked since something that can start a run. */
  #quiet = 0
  #polledAt = 0
  #isSuspended = false
  /** The worker with the full runs is gone, and the next one not yet here. */
  #isAlone = false

  #links: PdfLinks | null = null
  #exceeded: Exceeded | "silence" | null = null
  #reports: Diagnostic[] = []
  #reportedAt = 0
  /** It was opened again because of its .aux files, and they are still broken. */
  #hasReopened = false
  /** The log of the last run that ended. */
  #lastLog: string | null = null
  #log = ""
  #sentLog = ""
  /** What the core said about the last run. */
  #coreItems: CoreDiagnostic[] = []
  #background: Diagnostic[] = []
  readonly #live = new Map<number, { revision: number; items: Diagnostic[] }>()
  #jumps: Jumps | null = null
  readonly #packages = new Map<string, Map<string, CommandInfo>>()

  constructor(tools: SessionTools, { files, main, timeoutMs }: OpenInput) {
    this.#tools = tools
    this.#main = main
    this.#timeoutMs = timeoutMs
    const { store, search } = tools
    const absolute = (name: string) =>
      name.startsWith("/") ? name : `${projectFolder}/${name}`
    this.#pages = new Pages({
      read(path) {
        const node = store.find(path)
        return node && !node.kids
          ? (store.copy(node) as Uint8Array<ArrayBuffer>)
          : null
      },
      find(name) {
        // The copies of the project change place, and come and go.
        const own = absolute(name).replace(
          /^\/w\/build\/(?:bg\/)?src-body-\w+\//,
          `${projectFolder}/`
        )
        for (const path of new Set([own, absolute(name)])) {
          const node = store.find(path)
          if (node && !node.kids) return { path, stamp: node.stamp }
        }
        return null
      },
      search,
    })
    for (const [path, content] of files) this.#write(path, content)
    // The browser would keep what the page sent for long, up to 100 MB of images.
    for (const content of files.values()) {
      if (content.kind === "binary") release(content.bytes)
    }
  }

  // What the page asks for.

  update(changes: FileChange[]) {
    this.#pending.push(...changes)
  }

  compile(request: CompileRequest, emit: Compile["emit"]): Promise<void> {
    const changes = this.#pending
    this.#pending = []
    this.#isCancelled = false
    this.#revision = request.revision
    return new Promise((end) => {
      this.#compile = {
        request,
        changes,
        emit,
        end,
        hasPreview: false,
        shown: null,
        startedAt: awake(),
      }
      this.#wake()
    })
  }

  export(): Promise<ExportResult> {
    this.#isCancelled = false
    return new Promise((resolve, reject) => {
      this.#export = {
        resolve,
        reject,
        id: null,
        startedAt: awake(),
      }
      this.#wake()
    })
  }

  cancel() {
    this.#isCancelled = true
    this.#wake()
  }

  receive(message: PassResponse) {
    this.#responses.push(message)
    this.#wake()
  }

  /** There is a new worker for the full runs, which knows nothing yet. */
  replacePasses(connect: () => void) {
    this.#tasks.push(() => {
      connect()
      this.#tools.known.clear()
      this.#tools.processes.loseRemote()
      this.#exceeded = "silence"
      this.#lastLog = null
      this.#isAlone = false
      this.#isSuspended = false
    })
    this.#wake()
  }

  /** Runs when the core is not at work. */
  #ask<T>(work: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      this.#tasks.push(() => {
        try {
          resolve(work())
        } catch (error) {
          reject(error as Error)
        }
      })
      this.#wake()
    })
  }

  sourceToPage(location: SourceLocation): Promise<PageBox[]> {
    return this.#ask(() => this.#findJumps().sourceToPage(location))
  }
  pageToSource(location: PageLocation): Promise<SourceLocation | null> {
    return this.#ask(() => this.#findJumps().pageToSource(location))
  }

  commands(): Promise<CommandInfo[]> {
    return this.#ask(() => {
      const found = new Map<string, CommandInfo>()
      for (const path of packagesIn(this.#log).slice(0, commandFiles)) {
        let own = this.#packages.get(path)
        if (!own) {
          own = new Map()
          this.#packages.set(path, own)
          commandsIn(decode(this.#tools.store.read(path)), own)
        }
        for (const [name, info] of own) found.set(name, info)
      }
      for (const content of this.#files.values()) {
        if (content.kind === "text") commandsIn(content.text, found)
      }
      return [...found.values()]
    })
  }

  // The loop.

  #failed: ((error: unknown) => void) | null = null
  /** Rejects when the session cannot go on. */
  readonly failure = new Promise<never>((_, reject) => (this.#failed = reject))

  #wake() {
    if (this.#isLooping) return
    this.#isLooping = true
    this.#loop().catch((error: unknown) => this.#failed?.(error))
  }

  async #loop() {
    const { heart, watch, onStuck, processes } = this.#tools
    for (;;) {
      heart.beat("works")
      if (!this.#isAlone && watch.isStuck) {
        this.#isAlone = true
        watch.hear("idle")
        onStuck()
      }
      const isBusy = await this.#step()
      this.#tools.store.sweep()
      const now = awake()
      const isActive =
        this.#compile ||
        this.#export ||
        this.#isAlone ||
        now < this.#isActiveUntil
      const hasNews =
        this.#responses.length > 0 ||
        this.#tasks.length > 0 ||
        (this.#compile?.changes != null && !this.#isHeld) ||
        this.#isCancelled
      if (isBusy || hasNews) await this.#tools.turn()
      else if (isActive && processes.prepare(slice)) await this.#tools.turn()
      else if (isActive) await pause(5)
      else break
    }
    this.#isLooping = false
    heart.beat("idle")
    // Between the compiles, nothing has to run. The next one wakes it again.
    if (this.#expectsLayout && !this.#isSuspended) this.#suspend(true)
    void this.#guard()
  }

  /**
   * The other worker may still get a run ready, or be stuck and not hear that it
   * has to stop.
   */
  async #guard() {
    const { watch } = this.#tools
    if (this.#isGuarding) return
    this.#isGuarding = true
    while (!this.#isLooping && watch.isBusy) {
      if (watch.isStuck) this.#wake()
      else await pause(1000)
    }
    this.#isGuarding = false
  }

  #suspend(isSuspended: boolean) {
    this.#isSuspended = isSuspended
    if (isSuspended) this.#heldUntil = -Infinity
    this.#tools.toPasses({ type: "suspend", isSuspended })
  }

  /** Does what there is to do now. True if there is probably more. */
  async #step(): Promise<boolean> {
    for (const response of this.#responses.splice(0)) this.#take(response)
    for (const task of this.#tasks.splice(0)) await task()
    if (this.#isAlone) return false

    if (this.#isCancelled) this.#stop()
    const compile = this.#compile
    if (compile?.changes) {
      // An edit that is held waits for the run.
      this.#unsuspend()
      if (!this.#isHeld) this.#start(compile, compile.changes)
    }
    if (compile && this.#opening?.lists) await this.#showOpening(compile)
    if (this.#export?.id === null) {
      this.#unsuspend()
      this.#export.id = this.#isOpen
        ? this.#tools.core.exportPdf(exportPath)
        : -1
      if (!this.#isOpen) this.#finishExport(-1, null)
    }

    if (compile && this.#tools.processes.stopOutdated(this.#editedAt)) {
      this.#isOutdated = true
    }
    const now = awake()
    this.#quiet += Math.min(now - this.#polledAt, turnTime)
    this.#polledAt = now
    const next = this.#isOpen ? this.#tools.core.poll() : null
    if (next) await this.#handle(next.event, next.lists)
    const isBusy = next !== null
    if (isBusy) this.#stayActive()
    if (this.#compile && !this.#compile.changes) {
      return (await this.#show(this.#compile, isBusy)) || isBusy
    }
    return isBusy
  }

  /**
   * Without a layout, the core needs another full run to show an edit. With one, it
   * can typeset the paragraph alone.
   */
  get #isHeld() {
    return awake() < this.#heldUntil
  }

  #stayActive() {
    this.#isActiveUntil = awake() + grace
  }

  #unsuspend() {
    this.#stayActive()
    if (this.#isSuspended) this.#suspend(false)
  }

  /** Only for a viewer that has nothing: others keep the pages they know. */
  #canOpenEarly({ request }: Compile) {
    return !request.viewport && this.#pages.count === 0
  }

  async #showOpening(compile: Compile) {
    const { lists } = this.#opening!
    this.#opening = null
    if (!this.#canOpenEarly(compile)) return
    const output = await this.#pages.opening(lists!)
    if (!output || this.#isCancelled) return
    compile.hasPreview = true
    const { revision } = compile.request
    compile.emit({ type: "preview", revision, output })
  }

  #take(message: PassResponse) {
    if (message.type === "beat") return this.#tools.watch.hear(message.beat)
    if (message.type === "crash") throw new Error(message.detail)
    if (message.type === "opening") {
      if (this.#opening?.id !== message.id) return
      this.#opening.lists = message.lists
      if (message.isAll) this.#heldUntil = awake() + layoutLimit
      return
    }
    if (message.type === "pages") {
      return this.#tools.processes.turnPage(message.id, message.isLast)
    }
    if (message.type === "preamble") {
      return this.#tools.processes.learn(message.ms)
    }
    const { store, known, processes } = this.#tools
    const { id, output, changes, links, log } = message
    let { code, exceeded } = message
    try {
      applyChanges(known, store, changes)
    } catch (error) {
      if (!(error instanceof StorageFull)) throw error
      ;[code, exceeded] = [killed, "storage"]
    }
    processes.finish(id, code, output)
    this.#exceeded = exceeded
    this.#links = links
    if (log !== null) {
      this.#lastLog = log
      this.#reports = message.reports
      this.#reportedAt = awake()
    }
    this.#stayActive()
  }

  /**
   * A run was asked for. Called by the host, from inside the core. Says whether
   * its first pages are wanted before it ends.
   */
  passStarted(id: number): boolean {
    this.#expectsLayout = true
    this.#isRequested = false
    this.#passedAt = awake()
    const isEarly = this.#compile !== null && this.#canOpenEarly(this.#compile)
    this.#opening = isEarly ? { id, lists: null } : null
    return isEarly
  }

  /** How long a run can take in ms, so that this compile ends in time. */
  limit(): number {
    const now = awake()
    const { startedAt = now } = this.#compile ?? this.#export ?? {}
    return Math.max(1000, startedAt + this.#timeoutMs * share - now)
  }

  #stop() {
    this.#isCancelled = false
    const compile = this.#compile
    this.#compile = null
    if (compile) {
      // Its edits stay, so the next compile goes on from them.
      if (compile.changes) this.#pending.unshift(...compile.changes)
      const { revision } = compile.request
      compile.emit({ type: "cancelled", revision })
      compile.end()
    }
    const job = this.#export
    this.#export = null
    if (job) {
      this.#tools.processes.stopExport()
      const detail = "The export was cancelled"
      job.reject(new CompilerError({ reason: "cancelled", detail }))
    }
    this.#stayActive()
  }

  // Edits.

  #start(compile: Compile, changes: FileChange[]) {
    compile.changes = null
    this.#unsuspend()
    compile.emit({ type: "progress", stage: "running" })
    if (compile.request.fullPreview) this.#pages.startAgain()
    const last = new Map(changes.map((change) => [change.path, change]))
    let [needsLayout, needsNew] = [false, !this.#isOpen]
    const edited: ProjectPath[] = []
    if (last.size > 0) this.#editedAt = awake()
    for (const [path, change] of last) {
      const old = this.#files.get(path)
      if (change.type === "delete") {
        if (!old) continue
        this.#files.delete(path)
        this.#delete(path)
        if (isTex(path) || isStyle(path)) needsNew = true
        else needsLayout = true
      } else {
        const { content } = change
        if (old && isSame(old, content)) continue
        if (old?.kind === "text" && content.kind === "text") {
          // BibTeX or MakeIndex has to see it.
          needsLayout ||= hasNewReferences(old.text, content.text)
        }
        this.#write(path, content)
        const isText = content.kind === "text"
        if (isText && (isTex(path) || this.#isTracked(path))) edited.push(path)
        else if (isStyle(path) || isTex(path)) needsNew = true
        else needsLayout = true
      }
      if (isFont(path)) this.#pages.forgetFonts()
      this.#jumps = null
    }
    if (needsNew) this.#open()
    else {
      for (const path of edited) this.#edit(path)
      // The connection may be back. Each word that someone types would ask too.
      const isDue = last.size === 0 || awake() - this.#reportedAt > retryTime
      if (
        isDue &&
        this.#reports.some(({ message }) => message === text.unreachable)
      )
        needsLayout = true
      if (needsLayout) this.#requestLayout()
    }
  }

  #isTracked(path: ProjectPath) {
    return this.#isOpen && this.#tools.core.spans(path).length > 0
  }

  #delete(path: ProjectPath) {
    const { store } = this.#tools
    store.removePath(`${projectFolder}/${path}`)
    // The core copies the project for its runs, and never takes a file away.
    const folder = store.find(buildFolder)
    for (const name of folder?.kids ? store.names(folder) : []) {
      if (/^src-body-\d+$/.test(name)) {
        store.removePath(`${buildFolder}/${name}/${path}`)
      }
    }
  }

  #write(path: ProjectPath, content: FileContent) {
    const data =
      content.kind === "text"
        ? new TextEncoder().encode(content.text)
        : content.bytes.slice()
    this.#tools.store.put(`${projectFolder}/${path}`, data)
    const { kind } = content
    this.#files.set(
      path,
      kind === "text" ? content : { kind, hash: content.hash }
    )
  }

  #open() {
    const { core } = this.#tools
    if (this.#isOpen) core.close()
    this.#isOpen = false
    this.#tools.processes.startAgain()
    this.#heldUntil = -Infinity
    // It has copies of the project, also of files that are gone.
    this.#tools.store.removePath(buildFolder)
    this.#tools.store.makeFolder(buildFolder)
    this.#waiting.clear()
    this.#live.clear()
    this.#pages.restart()
    this.#isRequested = false
    this.#isOutdated = false
    this.#opening = null
    this.#coreItems = []
    this.#jumps = null
    if (!this.#files.has(this.#main)) {
      this.#expectsLayout = false
      this.#background = [says("error", text.noMainFile(this.#main))]
      return
    }
    core.open(this.#main)
    this.#isOpen = true
    this.#expectsLayout = true
  }

  #requestLayout() {
    if (!this.#isOpen) return
    this.#tools.core.requestLayout()
    this.#expectsLayout = true
    this.#isRequested = true
    this.#quiet = 0
  }

  #edit(path: ProjectPath) {
    const content = this.#files.get(path)!
    if (content.kind !== "text") return
    const result = this.#tools.core.setDocument(path, content.text)
    if (result.reasons.includes("unchanged")) return
    const { edit_id: edit, source_revision: revision, outcome } = result
    const { touched, added, removed } = outcome
    this.#quiet = 0
    if (result.routed !== "fast") this.#expectsLayout = true
    else {
      const waits = { edit, revision, since: awake() }
      for (const unit of [...touched, ...added]) this.#waiting.set(unit, waits)
    }
    if (added.length + removed.length > 0) this.#expectsLayout = true
    for (const unit of removed) this.#live.delete(unit)
    // Only a full run can tell that a mistake is gone.
    if (this.#background.some(({ range }) => range !== null)) {
      this.#requestLayout()
    }
  }

  // Events of the core.

  async #handle(event: CoreEvent, lists: Uint8Array<ArrayBuffer>[]) {
    switch (event.event) {
      case "ParagraphUpdate":
        return this.#takeUnit(event, lists[0]!)
      case "LayoutUpdate":
        return this.#takeLayout(event, lists)
      case "Diagnostics":
        if (event.source === "background") this.#coreItems = event.items
        return
      case "BackgroundScheduled":
        if (event.par_id !== null) this.#waiting.delete(event.par_id)
        this.#expectsLayout = true
        return
      case "PdfExported":
        return this.#finishExport(event.job_id, event.path)
      case "EngineState":
    }
  }

  async #takeUnit(event: UnitEvent, list: Uint8Array<ArrayBuffer>) {
    const { par_id: unit, status, versions } = event
    const { source_revision: revision } = versions
    const waits = this.#waiting.get(unit)
    if (waits && waits.edit <= event.edit_id) this.#waiting.delete(unit)
    this.#quiet = 0
    this.#jumps = null
    if (event.pagination_stale) this.#expectsLayout = true
    this.#live.delete(unit)
    if (event.diagnostics.length > 0) {
      const at = this.#spans().get(unit)
      const items = liveDiagnostics(event.diagnostics, at?.path, at?.first ?? 1)
      this.#live.set(unit, { revision, items })
    }
    const isShown = status !== "error" && (await this.#pages.unit(event, list))
    if (!isShown) this.#requestLayout()
  }

  #takeLayout(event: LayoutEvent, lists: Uint8Array<ArrayBuffer>[]) {
    const { convergence, versions, compile } = event
    const { state, reasons = [], pending_since: next } = convergence
    this.#heldUntil = -Infinity
    if (compile.state !== "Failed") this.#tools.processes.takeLayout()
    const isStale = state === "Stale"
    const revision = isStale ? next! - 1 : versions.source_revision
    const isProvisional =
      state === "Converging" && reasons.includes("another pass is running")
    this.#expectsLayout = isStale || isProvisional || this.#isRequested
    for (const [unit, waits] of this.#waiting) {
      if (waits.revision <= revision) this.#waiting.delete(unit)
    }
    for (const [unit, live] of this.#live) {
      if (live.revision <= revision) this.#live.delete(unit)
    }
    this.#jumps = null

    const { store } = this.#tools
    const log = this.#lastLog === null ? null : store.read(this.#lastLog)
    this.#log = decode(log)
    this.#background = log ? this.#readLog(log) : []
    if (state === "PassLimitReached")
      this.#background.push(says("warning", text.unsettled))
    if (compile.state === "Failed" && this.#isOutdated) {
      this.#isOutdated = false
      this.#requestLayout()
      return
    }
    // After a change of packages the core can stay with .aux files that the new
    // ones do not understand. This makes it start without them, once.
    if (!isStale && !isProvisional) {
      const isBroken = auxError.test(this.#log)
      if (isBroken && !this.#hasReopened) {
        this.#hasReopened = true
        this.#open()
        return
      }
      this.#hasReopened = isBroken
    }
    if (compile.state === "Failed") {
      this.#addReason()
      return
    }
    const pdf = `${buildFolder}/bg/layout-${versions.layout_version}.pdf`
    this.#pages.layout(event, lists, this.#links, pdf, revision)
  }

  #readLog(log: Uint8Array) {
    const files = this.#files.keys()
    return [
      ...this.#reports,
      ...readLog(log, { files, main: this.#main, items: this.#coreItems }),
    ].slice(0, 500)
  }

  /** Why there are no pages, if the log does not say it. */
  #addReason() {
    const why = this.#limit()
    if (why) this.#background.unshift(says("error", why))
    else if (!this.#background.some(isError)) {
      this.#background.unshift(says("error", text.stopped))
    }
  }

  /** What ended the last run, if it was not the document. */
  #limit(): string | null {
    const seconds = Math.round((this.#timeoutMs * share) / 1000)
    switch (this.#exceeded) {
      case "time":
        return text.outOfTime(seconds)
      case "silence":
        return text.outOfTime(this.#tools.watch.patience)
      case "memory":
        return text.outOfMemory
      case "storage":
        return text.outOfStorage
      case "network":
        return text.unreachable
      case null:
        return null
    }
  }

  // What the page gets.

  /** Sends what is new, and ends the compile if nothing more is to come. */
  async #show(compile: Compile, isBusy: boolean): Promise<boolean> {
    const { request, emit } = compile
    const { revision, viewport } = request
    const now = awake()
    for (const [unit, { since }] of this.#waiting) {
      if (now - since < unitLimit) continue
      this.#waiting.delete(unit)
      // A run that began after the edit has it already, and may just be long.
      if (since > this.#passedAt) this.#requestLayout()
    }
    const hasUnits = this.#waiting.size === 0
    const isSettled =
      !isBusy && hasUnits && !this.#expectsLayout && this.#quiet > quiet
    // Pages that wait for a full run stay as they are, so newer text can come.
    const isTail = hasUnits && !compile.hasPreview && this.#pages.count > 0

    this.#sendDiagnostics(compile)
    const output = await this.#pages.next(viewport, isSettled)
    if (output) {
      compile.hasPreview = true
      emit({ type: "preview", revision, output })
      return true
    }
    if (isTail) {
      compile.hasPreview = true
      const output = this.#pages.nothingNew(isSettled)
      emit({ type: "preview", revision, output })
    }
    if (!isSettled) return false

    if (this.#log !== this.#sentLog) {
      this.#sentLog = this.#log
      emit({ type: "log", text: this.#log })
    }
    const ok = !this.#diagnostics().some(isError)
    if (compile.shown === null) this.#sendDiagnostics(compile, true)
    this.#compile = null
    emit({ type: "done", revision, ok })
    compile.end()
    return false
  }

  #diagnostics(): Diagnostic[] {
    const live = [...this.#live.values()].flatMap(({ items }) => items)
    return [...live, ...this.#background]
  }

  #sendDiagnostics(compile: Compile, must = false) {
    const isEarly = this.#expectsLayout && this.#live.size === 0
    if (isEarly && !must) return
    const items = this.#diagnostics()
    const shown = JSON.stringify(items)
    if (shown === compile.shown) return
    compile.shown = shown
    compile.emit({ type: "diagnostics", items })
  }

  #finishExport(id: number, path: string | null) {
    const job = this.#export
    if (job?.id !== id) return
    this.#export = null
    const { store } = this.#tools
    const name = this.#main
      .split("/")
      .at(-1)!
      .replace(/\.[^.]*$/, "")
    const log = store.read(`${buildFolder}/export/${name}.log`)
    const node = path === null ? null : store.find(path)
    const data = node && !node.kids ? store.copy(node) : null
    const diagnostics = this.#isOpen
      ? log
        ? this.#readLog(log)
        : []
      : [...this.#background]
    if (!data && !diagnostics.some(isError)) {
      diagnostics.unshift(says("error", this.#limit() ?? text.noPdf))
    }
    store.removePath(exportPath)
    const revision = this.#revision
    job.resolve({
      revision,
      data: data as ExportResult["data"],
      diagnostics,
    })
  }

  // Jumps.

  #spans(): Map<number, SourceUnit> {
    const units = new Map<number, SourceUnit>()
    if (!this.#isOpen) return units
    for (const [path, content] of this.#files) {
      if (content.kind !== "text") continue
      const spans = this.#tools.core.spans(path)
      if (spans.length === 0) continue
      const data = new TextEncoder().encode(content.text)
      let [at, line] = [0, 1]
      const lineAt = (end: number) => {
        // They come in order, so each byte is read once.
        if (end < at) [at, line] = [0, 1]
        for (; at < end; at++) if (data[at] === 10) line++
        return line
      }
      for (const { id, range } of spans) {
        const first = lineAt(range.start)
        const end = data[range.end - 1] === 10 ? range.end - 1 : range.end
        units.set(id, { path, first, last: lineAt(end) })
      }
    }
    return units
  }

  #findJumps(): Jumps {
    this.#jumps ??= new Jumps(
      this.#pages.jumpSource(this.#spans(), (path) => {
        const content = this.#files.get(path)
        return content?.kind === "text" ? content.text : undefined
      })
    )
    return this.#jumps
  }
}

const isError = ({ severity }: Diagnostic) => severity === "error"
const decode = (data: Uint8Array | null) =>
  data ? new TextDecoder().decode(data) : ""
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function isSame(a: ProjectFile, b: FileContent) {
  if (a.kind === "text") return b.kind === "text" && a.text === b.text
  return b.kind === "binary" && a.hash === b.hash
}

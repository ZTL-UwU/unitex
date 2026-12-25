import type {
  FileChange,
  FileContent,
  ProjectPath,
  ProjectSnapshot,
} from "@unitex/project-model"

import {
  buildKey,
  calendarDate,
  type BuildCache,
  type FinishedBuild,
} from "./cache.ts"
import type { EngineOffer } from "./choose-engine.ts"
import type { Diagnostic } from "./diagnostics.ts"
import {
  CompilerError,
  type BuildOptions,
  type CommandInfo,
  type CompileRequest,
  type ExportResult,
  type OptionalSessionMethod,
  type Session,
} from "./driver.ts"
import type { CompileEvent, Failure } from "./events.ts"
import type { PageBox, PageLocation, SourceLocation } from "./location.ts"
import type { PageImage, Preview } from "./preview.ts"
import { limitTime, startTimer, stopTimer, type Timer } from "./time.ts"

/**
 * Runs one engine for one project, and is what the screens talk to. The live
 * preview and the final build each have a scheduler of their own.
 *
 * **Compiles.** One runs and at most one waits. A newer edit joins the waiting
 * one, so the last compile always has the last edit. Newer text stops a running
 * compile in two cases:
 *
 * - It has shown a preview, so only pages out of view are left.
 * - It takes much longer than the last one did, as with an endless loop in the
 *   document. Each time, the next one gets twice as long, so that steady typing
 *   cannot keep a slow document from ever showing.
 *
 * **Stopping.** A session that does not stop soon is closed, and the next work
 * gets a new one. No engine in a worker can stop a document that never ends.
 *
 * **Revisions.** `revision` counts the edits given to this scheduler and goes on
 * when a session is replaced. The numbers a session gets are different: they
 * start at 0 and count the updates sent to it. Only `revision` leaves here.
 *
 * **Late results.** A compile of older text than the current is late. Its
 * preview is shown. It is not stored, and an export never uses it: see `export`.
 *
 * **Errors in the document** are a normal result. The previews before them stay,
 * because the engine sends nothing or sends pages that replace them.
 *
 * **Engine failures** (crash, timeout, out of memory, or a driver that breaks the
 * rules of `Session`) close the session. The first one opens a new session with
 * the current files and tries again. The next one is reported in `failure`. A
 * new retry is allowed after
 *
 * - a finished compile of text that is newer than the retry, or
 * - `compile`, `export` or `restart`, which are the user's own doing.
 *
 * A compile that only repeats the text of the retry does not count, so a project
 * whose export always crashes cannot go round for ever. After a report, an edit
 * can still be the cure: it gets one attempt, after a pause in typing.
 *
 * **Setup problems** (`missing`) are reported at once. Edits do not install
 * anything, so nothing runs again until `compile`, `export` or `restart`.
 *
 * **The engine** changes only when the caller calls `restart`. The scheduler
 * offers others in `failure` and never takes one by itself.
 *
 * Time limits are the driver's task: see `BuildOptions.timeoutMs`.
 */
export interface Scheduler {
  /** The same object until something in it changes. For `useSyncExternalStore`. */
  getState(): SchedulerState
  /** Calls `listener` after every change. Returns how to stop that. */
  subscribe(listener: () => void): () => void

  /**
   * Shows previews in `viewer`, which starts empty and gets a full one first.
   * After that it gets every one, in order. There is one viewer at a time: a new
   * one takes the place of the old. In `manual` mode, a viewer of anything but
   * PDFs stays empty until the next compile. Returns how to detach it.
   */
  attachViewer(viewer: Viewer): () => void
  /** What the viewer shows. Counts from the next compile on: see `drawPages`. */
  setView(view: View): void

  /** Edits that have been made, one step after what the scheduler has. */
  edit(changes: FileChange[]): void
  /** Compiles now, unless a compile of this text is already running. */
  compile(): void
  /**
   * Makes a PDF of the text at the moment the work starts, which is at once if
   * nothing runs. Edits made meanwhile wait until it is ready, so they neither
   * end up in it nor make it late. After a crash it is made of the current text.
   *
   * `rebuild` ignores finished builds and compiles again. Rejects with a
   * `CompilerError`: `cancelled` after `cancel`, `restart` or `close`, otherwise
   * the failure that is also in the state.
   */
  export(options?: { rebuild?: boolean }): Promise<ExportResult>
  /** Stops the running and the waiting work. The next edit starts again. */
  cancel(): void
  /**
   * Starts again in a new session. This is the only way to change the engine, the
   * build options, or the project's requirement, which needs a new choice of
   * engine too. What is left out stays as it is.
   */
  restart(changes?: Partial<SchedulerSetup>): void
  /**
   * Ends everything. From the moment of the call, no listener or viewer is
   * called. The promise resolves when all sessions are closed, or after some
   * seconds if a driver does not manage to.
   */
  close(): Promise<void>

  /*
   * As in `Session`. They have an empty answer if the engine cannot do it, which
   * `methods` in the state tells, or if there is no session now.
   */
  sourceToPage(location: SourceLocation): Promise<PageBox[]>
  pageToSource(location: PageLocation): Promise<SourceLocation | null>
  commands(): Promise<CommandInfo[]>
  drawPages(pages: number[], scale: number): Promise<PageImage[]>
  /** Call it when the caret has moved and rests. Does nothing if it cannot. */
  prepare(location: SourceLocation): Promise<void>
}

/** What a session is opened with. */
export interface SchedulerSetup {
  /** `chosen` from `chooseEngine`. */
  engine: EngineOffer
  /** `alternatives` from `chooseEngine`, to offer after a failure. */
  alternatives: EngineOffer[]
  /** The project as it is now. Later edits start from here. */
  project: ProjectSnapshot
  build: BuildOptions
}

export interface SchedulerOptions extends SchedulerSetup {
  /**
   * - `auto`: compiles from the start and after edits. An incremental engine
   *   does so at once, any other after a pause in typing.
   * - `manual`: only `compile` and `export` start work.
   */
  mode: "auto" | "manual"
  /** The pause in typing. */
  pauseMs?: number
  /** How long a compile that shows nothing at least keeps newer text waiting. */
  patienceMs?: number
  /**
   * Finished builds, for `export`. Not used for an engine on a server: that has
   * its own cache, its own time zone, and may build newer edits of others.
   */
  cache?: BuildCache
}

export type View = Pick<CompileRequest, "viewport" | "scale">

export type Viewer = (update: PreviewUpdate) => void
export interface PreviewUpdate {
  /** The scheduler's own count, as in `SchedulerState`. */
  revision: number
  /** The text has changed since. Show it all the same. */
  late: boolean
  /** The viewer owns all data in it, and closes the bitmaps. */
  output: Preview
}

export interface SchedulerState {
  /**
   * - `opening`: the engine starts. Also when it starts again after a crash.
   * - `idle`: nothing to do, or waiting for a pause in typing.
   * - `failed`: see `failure`. Nothing runs.
   */
  status: "opening" | "compiling" | "exporting" | "idle" | "failed" | "closed"
  /** From the engine's latest `progress`. Null if it does not say. */
  stage: Extract<CompileEvent, { type: "progress" }>["stage"] | null
  /** The engine in use. Its results are approximate if `mismatch` is set. */
  engine: EngineOffer
  /** What the engine's session can do. Empty without a session. */
  methods: OptionalSessionMethod[]
  /** The current text. */
  revision: number
  /** This engine's latest finished compile. `ok` means without errors. */
  result: { revision: number; ok: boolean; late: boolean } | null
  /** Of the latest compile or export that got as far as reporting them. */
  diagnostics: { revision: number; items: Diagnostic[] }
  /** The latest compile's log so far. */
  log: string
  /**
   * The text that the viewer shows. Lower than `revision` if it is behind, such
   * as after an error that leaves the last good preview. Null for an empty viewer.
   */
  previewRevision: number | null
  /** Stays until something is built, or the user starts something. */
  failure: SchedulerFailure | null
}

export interface SchedulerFailure {
  failure: Failure
  /** The other engines. Pass the one the user picks to `restart`. */
  offers: EngineOffer[]
}

/** One session, from before it opens until it is dropped. */
interface Run {
  /** Null while it opens. */
  session: Session | null
  /** Changes made since the last update, by path. Null before it opens. */
  unsent: Map<ProjectPath, FileChange> | null
  /** The session's own revision, and which of ours that is. */
  updates: number
  sent: number
  busy: boolean
  /** Whether the user stopped the present piece of work. */
  cancelled: boolean
  /** The session was asked to stop, and is closed at this time. */
  stopping: { timer: Timer; until: number } | null
  /** Runs until the present compile has taken too long. */
  patience: Timer | null
  /** The running compile. */
  building: Building | null
  /** The session's latest finished compile. */
  built: { revision: number; date: string } | null
}

interface Building {
  revision: number
  startedAt: number
  /** The day it started, which the document can print. */
  date: string
  /** Asked for a full preview. */
  full: boolean
  /** Has sent a preview. */
  started: boolean
  /** Only pages out of view are left. */
  inTail: boolean
  /** Has taken longer than newer text has to wait. */
  isLong: boolean
  /** An export needs all of it. */
  forExport: boolean
  /** We stopped it, because newer text waits. */
  superseded: boolean
}

interface ExportJob {
  rebuild: boolean
  resolve(result: ExportResult): void
  reject(error: CompilerError): void
}

const closeLimitMs = 5000
/** After this, a session that should stop is closed. */
const stopLimitMs = 3000
/** Longer if it is only slow, because a new session costs more than that. */
const tailStopLimitMs = 10_000

export function createScheduler(options: SchedulerOptions): Scheduler {
  const { mode, pauseMs = 1000, patienceMs = 20_000, cache } = options
  let { engine, alternatives, project, build } = options
  let files = toMap(project)
  let view: View = {}

  /** The only session in use. Whatever comes from another one is ignored. */
  let current: Run | null = null
  /** The waiting compile. It has no content: it takes the files as they are. */
  let wanted = false
  let pause: Timer | null = null
  let exports: ExportJob[] = []
  /** `patienceMs`, or more if this document needs it. */
  let patience = patienceMs
  /** The text of the last retry, until newer text is built. */
  let retriedAt: number | null = null

  let viewer: Viewer | null = null
  /** The viewer needs a full preview: it is new, or the session is. */
  let needsFull = true
  /** The latest preview, if it is a PDF. It suits a new viewer as it is. */
  let lastPdf: PreviewUpdate | null = null

  /** Work that has not returned yet, also for sessions no longer in use. */
  const working = new Set<Promise<void>>()
  let closes: Promise<unknown> = Promise.resolve()
  let closed: Promise<void> | null = null

  const listeners = new Set<() => void>()
  let state: SchedulerState = {
    status: "idle",
    stage: null,
    engine,
    methods: [],
    revision: 0,
    result: null,
    diagnostics: { revision: 0, items: [] },
    log: "",
    previewRevision: null,
    failure: null,
  }

  function set(patch: Partial<SchedulerState>) {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) {
      // One of the others may have unsubscribed it, or closed everything.
      if (listeners.has(listener)) callOut(listener)
    }
  }

  /** The status when nothing runs. */
  const rest = () =>
    set({ status: state.failure ? "failed" : "idle", stage: null })

  /** Listeners can call the scheduler, so ask this after each `set`. */
  const isStopped = (run: Run) => run !== current || run.cancelled

  function want() {
    wanted = true
    wake()
    makeWay()
  }

  /**
   * Stops the running compile if other work waits, and the pages in view are done
   * or take too long.
   */
  function makeWay() {
    const run = current
    const building = activeBuild()
    if (!run || !building) return
    if (building.forExport || building.superseded) return
    // An export of the same text needs the rest of it.
    const isOld = building.revision < revision()
    if (!wanted && !(exports.length > 0 && isOld)) return
    if (!building.inTail) {
      // A slow download is no sign of a problem in the document.
      if (!building.isLong || !isOld || state.stage === "loading") return
      patience *= 2
    }
    building.superseded = true
    stopWork(run, building.inTail ? tailStopLimitMs : stopLimitMs)
  }

  function stopWork(run: Run, limitMs = stopLimitMs) {
    try {
      run.session!.cancel()
    } catch (error) {
      return fail(run, error)
    }
    // Asking again does not give it more time.
    const until = Date.now() + limitMs
    if (run.stopping && run.stopping.until <= until) return
    hasStopped(run)
    const timer = startTimer(() => {
      if (run !== current) return
      drop()
      if (!wanted && exports.length === 0) rest()
      wake()
    }, limitMs)
    run.stopping = { timer, until }
  }

  function hasStopped(run: Run) {
    if (run.stopping) stopTimer(run.stopping.timer)
    run.stopping = null
  }

  function wake() {
    if (closed || current?.busy || !(wanted || exports.length > 0)) return
    current ??= {
      session: null,
      unsent: null,
      updates: 0,
      sent: 0,
      busy: false,
      cancelled: false,
      stopping: null,
      patience: null,
      building: null,
      built: null,
    }
    const run = current
    run.busy = true
    const work = doWork(run)
    working.add(work)
    void work.then(() => working.delete(work))
  }

  /** Never rejects. */
  async function doWork(run: Run): Promise<void> {
    try {
      if (!run.session) await open(run)
      // A listener can have stopped it when nothing ran in it yet.
      hasStopped(run)
      while (run === current && (exports.length > 0 || wanted)) {
        run.cancelled = false
        if (exports.length > 0) await makePdf(run)
        else {
          sendEdits(run)
          await compile(run)
        }
        hasStopped(run)
      }
    } catch (error) {
      fail(run, error)
    }
    run.busy = false
    run.cancelled = false
    if (run === current) rest()
  }

  async function open(run: Run) {
    set({ status: "opening", stage: null })
    // The engine that ran out of memory should be gone before the next starts.
    await closes
    if (run !== current) return
    run.sent = revision()
    run.unsent = new Map()
    const session = await engine.driver.open(snapshot(), build)
    if (run !== current) return closeSession(session)
    run.session = session
    const methods = optionalMethods.filter((name) => session[name])
    set({ methods })
  }

  const revision = () => state.revision
  const snapshot = (): ProjectSnapshot => ({
    requirement: project.requirement,
    files: [...files].map(([path, content]) => ({ path, content })),
  })

  function sendEdits(run: Run) {
    if (run.unsent!.size > 0) {
      const changes = [...run.unsent!.values()]
      run.unsent!.clear()
      run.updates += 1
      run.session!.update(changes)
    }
    run.sent = revision()
  }

  /** Compiles what was sent. Says whether it got to the end. */
  async function compile(run: Run, forExport = false): Promise<boolean> {
    const at = run.sent
    if (at === revision()) {
      // This compile is the one that was waiting.
      wanted = false
      stopTimer(pause)
    }
    set({ status: "compiling", stage: null, log: "" })
    if (isStopped(run)) return false

    const building: Building = {
      revision: at,
      startedAt: Date.now(),
      date: calendarDate(),
      full: needsFull,
      started: false,
      inTail: false,
      isLong: false,
      forExport,
      superseded: false,
    }
    run.building = building
    const stream = run.session!.compile({
      revision: run.updates,
      ...view,
      ...(needsFull && { fullPreview: true }),
    })
    run.patience = startTimer(() => {
      building.isLong = true
      makeWay()
    }, patience)
    try {
      return await followBuild(run, building, stream[Symbol.asyncIterator]())
    } finally {
      stopTimer(run.patience)
    }
  }

  async function followBuild(
    run: Run,
    building: Building,
    events: AsyncIterator<CompileEvent>
  ): Promise<boolean> {
    const at = building.revision
    for (;;) {
      const step = await events.next()
      if (run !== current) {
        if (!step.done) discard(step.value)
        void quietly(async () => events.return?.())
        return false
      }
      if (step.done) throw broken("A compile ended without a last event")
      const event = step.value
      if ("revision" in event && event.revision !== run.updates) {
        discard(event)
        throw broken("An event has the revision of another compile")
      }

      switch (event.type) {
        case "progress":
          set({ stage: event.stage })
          makeWay()
          break
        case "log":
          set({ log: state.log + event.text })
          break
        case "diagnostics":
          set({ diagnostics: { revision: at, items: event.items } })
          break
        case "preview":
          building.started = true
          building.inTail = "complete" in event.output && !event.output.complete
          show({ revision: at, late: at < revision(), output: event.output })
          makeWay()
          break
        case "failed":
          throw new CompilerError(
            event.reason === "missing"
              ? {
                  reason: event.reason,
                  detail: event.detail,
                  missing: event.missing,
                }
              : { reason: event.reason, detail: event.detail }
          )
        case "cancelled":
          // Otherwise the last edit would be lost without a word.
          if (!wasStopped(run)) throw broken("A compile stopped by itself")
          void expectEnd(run, events)
          run.building = null
          return false
        case "done": {
          void expectEnd(run, events)
          run.building = null
          run.built = { revision: at, date: building.date }
          patience = Math.max(patienceMs, 2 * (Date.now() - building.startedAt))
          if (retriedAt !== null && at > retriedAt) retriedAt = null
          const result = { revision: at, ok: event.ok, late: at < revision() }
          set({ result, failure: null })
          return !isStopped(run)
        }
      }
    }
  }

  /** Checks that nothing follows the last event. Nothing waits for this. */
  async function expectEnd(run: Run, events: AsyncIterator<CompileEvent>) {
    const isUnwanted = wasStopped(run)
    try {
      const step = await events.next()
      if (step.done) return
      discard(step.value)
      throw broken("A compile sent an event after its last one")
    } catch (error) {
      fail(run, error, isUnwanted)
    }
  }

  async function makePdf(run: Run) {
    // Those that come later wait for the next round, with the newer text.
    const jobs = [...exports]
    const rebuild = jobs.some((job) => job.rebuild)
    sendEdits(run)
    const at = run.sent
    const date = calendarDate()
    // Read before anything can edit the files.
    const text = snapshot()
    set({ status: "exporting", stage: null })
    if (isStopped(run)) return

    const store = engine.place === "server" ? undefined : cache
    // Without a key, as on a page over plain HTTP, it works without the cache.
    const key =
      store &&
      (await quietly(() =>
        buildKey({
          project: text,
          toolchain: toolchainOf(engine),
          options: build,
          date,
        })
      ))
    let pdf: Omit<ExportResult, "revision"> | null = null
    if (key && !rebuild && !build.clean) {
      pdf = (await quietly(() => store!.get(key))) ?? null
    }
    if (isStopped(run)) return

    if (!pdf) {
      // Yesterday's compile of the same text can show yesterday's date.
      const { built } = run
      if (rebuild || built?.revision !== at || built.date !== date) {
        if (!(await compile(run, true))) return
        set({ status: "exporting", stage: null })
        if (isStopped(run)) return
      }
      const result = await exportSession(run)
      if (!result || isStopped(run)) return
      pdf = { data: result.data, diagnostics: result.diagnostics }
      if (key && isFinished(pdf) && calendarDate() === date) {
        const finished = pdf
        void quietly(() => store!.set(key, finished))
      }
    }

    exports = exports.filter((job) => !jobs.includes(job))
    for (const job of jobs) job.resolve({ revision: at, ...pdf })
    set({ diagnostics: { revision: at, items: pdf.diagnostics } })
  }

  /** Null if the user stopped it. */
  async function exportSession(run: Run): Promise<ExportResult | null> {
    try {
      const result = await run.session!.export("pdf")
      if (result.revision !== run.updates) {
        throw broken("An export has the revision of another compile")
      }
      return result
    } catch (error) {
      const isCancelled =
        error instanceof CompilerError && error.data.reason === "cancelled"
      if (run.cancelled && isCancelled) return null
      throw error
    }
  }

  function show(update: PreviewUpdate) {
    const { output, revision } = update
    const isFull = output.kind === "pdf" || output.full
    lastPdf = output.kind === "pdf" ? update : null
    // A viewer that came in mid-compile waits for the full one it asked for.
    if (!viewer || (needsFull && !isFull)) return discardPreview(output)
    needsFull = false
    const target = viewer
    const own = output.kind === "pdf" ? copyPdf(output) : output
    callOut(() => target({ ...update, output: own }))
    if (viewer === target) set({ previewRevision: revision })
  }

  /** Whether we, or the user, stopped what it does. */
  const wasStopped = (run: Run) =>
    run.cancelled || Boolean(run.building?.superseded)

  /** The session is of no more use. Safe to call for one that is gone. */
  function fail(run: Run, error: unknown, isUnwanted = wasStopped(run)) {
    if (run !== current) return
    const failure = toFailure(error)
    drop()
    if (isUnwanted) {
      // Nobody waits for this any more. Newer work is another matter.
      rest()
      return wake()
    }
    if (failure.reason !== "missing" && retriedAt === null) {
      retriedAt = revision()
      return want()
    }
    clearWork(new CompilerError(failure))
    const isOther = (offer: EngineOffer) =>
      offer.driver.id !== engine.driver.id || offer.place !== engine.place
    const offers = alternatives.filter(isOther)
    set({ status: "failed", stage: null, failure: { failure, offers } })
  }

  /** Forgets the session and closes it. One that still opens closes later. */
  function drop() {
    const run = current
    current = null
    needsFull = true
    if (state.methods.length > 0) state = { ...state, methods: [] }
    if (!run) return
    hasStopped(run)
    stopTimer(run.patience)
    if (run.session) closeSession(run.session)
  }

  function closeSession(session: Session) {
    const closing = quietly(async () => session.close())
    closes = Promise.all([closes, limitTime(closing, closeLimitMs, undefined)])
  }

  function clearWork(error: CompilerError) {
    wanted = false
    stopTimer(pause)
    const jobs = exports
    exports = []
    for (const job of jobs) job.reject(error)
  }

  /** The user starts something: forget what went wrong before. */
  function startAfresh() {
    retriedAt = null
    if (!state.failure) return
    const { status } = state
    set({ failure: null, status: status === "failed" ? "idle" : status })
  }

  /** The compile that runs now and is meant to finish. */
  const activeBuild = () => (current?.cancelled ? null : current?.building)

  /** Asks the session, or gives `none` if there is no answer. */
  async function ask<T>(
    question: (session: Session) => Promise<T> | undefined,
    none: T,
    discardAnswer?: (answer: T) => void
  ): Promise<T> {
    const run = current
    if (!run?.session) return none
    try {
      const answer = await question(run.session)
      if (answer === undefined) return none
      if (run === current) return answer
      discardAnswer?.(answer)
    } catch (error) {
      const isHarmless = error instanceof CompilerError && !error.failure
      if (!isHarmless) fail(run, error)
    }
    return none
  }

  const scheduler: Scheduler = {
    getState: () => state,

    subscribe(listener) {
      // A function of its own, so that subscribing twice works.
      const entry = () => listener()
      if (!closed) listeners.add(entry)
      return () => void listeners.delete(entry)
    },

    attachViewer(next) {
      if (closed) return () => {}
      const entry: Viewer = (update) => next(update)
      viewer = entry
      needsFull = true
      set({ previewRevision: null })
      const building = activeBuild()
      const isOnItsWay = building?.full && !building.started
      if (lastPdf) {
        show({ ...lastPdf, late: lastPdf.revision < revision() })
        // The session, perhaps of another engine, still knows no viewer.
        needsFull = true
      } else if (mode === "auto" && state.status !== "failed" && !isOnItsWay) {
        want()
      }
      return () => {
        if (viewer !== entry) return
        viewer = null
        needsFull = true
        set({ previewRevision: null })
      }
    },

    setView(next) {
      view = { ...next }
    },

    edit(changes) {
      if (closed || changes.length === 0) return
      const unsent = current?.unsent
      for (const change of changes) {
        const { path } = change
        if (change.type === "write") files.set(path, change.content)
        else files.delete(path)
        // Only the last change of a file counts, in the place of the last. So
        // after a rename from `A` to `a`, the delete still comes first.
        unsent?.delete(path)
        unsent?.set(path, change)
      }
      const { result, failure } = state
      set({
        revision: revision() + 1,
        ...(result && { result: { ...result, late: true } }),
      })
      if (closed || mode === "manual") return
      if (failure?.failure.reason === "missing") return
      if (engine.info.incremental && !failure) return want()
      stopTimer(pause)
      pause = startTimer(want, pauseMs)
    },

    compile() {
      if (closed) return
      startAfresh()
      if (activeBuild()?.revision !== revision()) want()
    },

    export({ rebuild = false } = {}) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(stopped("The scheduler is closed"))
        exports.push({ rebuild, resolve, reject })
        startAfresh()
        wake()
        makeWay()
      })
    },

    cancel() {
      if (closed) return
      clearWork(stopped("Cancelled"))
      const run = current
      if (!run?.busy) return
      if (!run.session) {
        drop()
        return rest()
      }
      run.cancelled = true
      stopWork(run)
    },

    restart(changes = {}) {
      if (closed) return
      clearWork(stopped("The engine was restarted"))
      drop()
      retriedAt = null
      patience = patienceMs
      engine = changes.engine ?? engine
      alternatives = changes.alternatives ?? withOther(state.engine)
      build = changes.build ?? build
      if (changes.project) {
        project = changes.project
        files = toMap(project)
      }
      set({
        status: "idle",
        stage: null,
        engine,
        result: null,
        failure: null,
        ...(changes.project && { revision: revision() + 1 }),
      })
      if (mode === "auto") want()
    },

    close() {
      if (closed) return closed
      listeners.clear()
      viewer = null
      lastPdf = null
      clearWork(stopped("The scheduler is closed"))
      drop()
      state = { ...state, status: "closed", stage: null }
      const works = Promise.all(working)
      closed = limitTime<unknown>(works, closeLimitMs, null)
        // Last, because a session that was still opening closes only now.
        .then(() => closes)
        .then(() => {})
      return closed
    },

    sourceToPage: (location) =>
      ask((session) => session.sourceToPage?.(location), []),
    pageToSource: (location) =>
      ask((session) => session.pageToSource?.(location), null),
    commands: () => ask((session) => session.commands?.(), []),
    drawPages: (pages, scale) =>
      ask((session) => session.drawPages?.(pages, scale), [], closeImages),
    prepare: (location) =>
      ask((session) => session.prepare?.(location), undefined),
  }

  /** After a switch, the engine from before is one to offer. */
  function withOther(before: EngineOffer): EngineOffer[] {
    return before === engine || alternatives.includes(before)
      ? alternatives
      : [...alternatives, before]
  }

  if (mode === "auto") want()
  return scheduler
}

const optionalMethods: OptionalSessionMethod[] = [
  "sourceToPage",
  "pageToSource",
  "commands",
  "drawPages",
  "prepare",
]

const toMap = (project: ProjectSnapshot) =>
  new Map<ProjectPath, FileContent>(
    project.files.map(({ path, content }) => [path, content])
  )

const toolchainOf = ({ driver, place, info }: EngineOffer) => [
  place,
  driver.id,
  info.version ?? "",
  info.fingerprint ?? "",
  JSON.stringify(info.provides),
]

const isFinished = (
  pdf: Omit<ExportResult, "revision">
): pdf is FinishedBuild =>
  pdf.data !== null &&
  !pdf.diagnostics.some(({ severity }) => severity === "error")

const broken = (detail: string) =>
  new CompilerError({ reason: "crash", detail: `Driver error: ${detail}` })
const stopped = (detail: string) =>
  new CompilerError({ reason: "cancelled", detail })

/** Anything a driver throws. If it is not a failure, the driver has a bug. */
const toFailure = (error: unknown): Failure =>
  (error instanceof CompilerError && error.failure) || {
    reason: "crash",
    detail: `Driver error: ${error}`,
  }

/** Runs what may fail without consequences. */
async function quietly<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch {
    return undefined
  }
}

/** An error in a listener shows up as unhandled and does not stop the work. */
function callOut(action: () => void) {
  try {
    action()
  } catch (error) {
    void Promise.reject(error)
  }
}

/** A viewer that sends its PDF to a worker, as pdf.js does, empties the bytes. */
const copyPdf = (pdf: Extract<Preview, { kind: "pdf" }>): Preview => ({
  ...pdf,
  data: pdf.data.slice(),
  ...(pdf.synctex && {
    synctex: { ...pdf.synctex, data: pdf.synctex.data.slice() },
  }),
})

/** Frees the bitmaps of a preview that no viewer gets. */
function discard(event: CompileEvent) {
  if (event.type === "preview") discardPreview(event.output)
}
function discardPreview(output: Preview) {
  if (output.kind !== "bitmap-pages") return
  closeImages(output.pages.flatMap(({ image }) => (image ? [image] : [])))
}
function closeImages(images: PageImage[]) {
  for (const { bitmap } of images) bitmap.close()
}

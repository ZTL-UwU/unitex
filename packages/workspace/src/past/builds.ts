import type { EngineChoice } from "@unitex/compiler-api/choose-engine"
import type { Diagnostic, Preview } from "@unitex/compiler-api"
import type {
  Scheduler,
  SchedulerFailure,
  SchedulerState,
} from "@unitex/compiler-api/scheduler"
import type { Moment, ProjectHistory } from "@unitex/history"
import {
  createPreview,
  type PreviewController,
  type PreviewOptions,
} from "@unitex/preview"
import {
  diffSnapshots,
  sameRequirement,
  takeSnapshot,
  type BlobStore,
  type ProjectPath,
  type ProjectSnapshot,
} from "@unitex/project-model"

import type { EngineLoan } from "../compile-session.ts"
import { createStore, type Store } from "../store.ts"
import { findLines, type PageLines, type SourceFile } from "./lines.ts"

/** Why a state has no pages. */
export type NoPages =
  /** Nothing was there yet. */
  | { type: "empty" }
  | { type: "project"; problem: "meta" | "target" | "main" }
  | { type: "no-engine"; choice: EngineChoice; language: "latex" | "typst" }
  /** `engine` is its name, for people. */
  | { type: "failed"; failure: SchedulerFailure; engine: string }
  /** The document has errors that leave nothing to show. */
  | { type: "errors"; errors: readonly Diagnostic[] }

/** What building one state came to. */
export type PastResult = {
  /** Binary files whose content could not be had. */
  missing: readonly ProjectPath[]
} & (
  | {
      type: "pages"
      preview: PreviewController
      /** Null until they were found. */
      lines: PageLines | null
      /** Pages with errors can lack something. */
      errors: readonly Diagnostic[]
    }
  | { type: "none"; why: NoPages }
)

export type PastStage = "files" | "queued" | "loading" | "running"

export interface PastState {
  /** What is there of the wanted moments, and of those shown in their place. */
  results: ReadonlyMap<Moment, PastResult>
  /** The one that is being built. */
  building: { moment: Moment; stage: PastStage } | null
  /**
   * For a wanted one that does not build: the nearest that does. Without a
   * moment the search goes on, or it found none.
   */
  nearest: ReadonlyMap<Moment, { moment: Moment | null; isSearching: boolean }>
  /**
   * The latest that was the present one and is built. It stands in for the
   * present one while people write.
   */
  lastNow: Moment | null
  /** Viewers whose moments are not wanted any more, until others are ready. */
  previous: readonly PreviewController[]
}

export interface PastBuildsOptions {
  loan: EngineLoan
  blobs: BlobStore
  history: () => Pick<ProjectHistory, "projectAt"> | null
  /** Moments that could take the place of this one, the best first. */
  around: (moment: Moment) => readonly Moment[]
  /** What tells that missing files may be there now. Null on this computer. */
  files: { subscribe(listener: () => void): () => void } | null
  previewOptions: (
    moment: Moment
  ) => Pick<PreviewOptions, "onMarkClick" | "onScroll" | "onOpenLink">
}

/** Builds older states of a project, one at a time. */
export interface PastBuilds extends Store<PastState> {
  /**
   * What is on the screen, and then what may soon be. Everything else that was
   * asked for before is dropped, but some of what is finished is kept. `now` is
   * the present one, if it is among them: it moves on while people write.
   */
  want(moments: readonly Moment[], now: Moment | null): void
  /** Builds a state again that failed. */
  retry(moment: Moment): void
  stopSearch(moment: Moment): void
  close(): void
}

/** Finished states, for going back to them. They can be 30 MB each. */
const maxKept = 8
const maxBytes = 64 * 1024 * 1024
/** How many others are tried in place of one that does not build. */
const maxTries = 5
/** How long to wait for files from the server. */
const fileWaitMs = 20_000

/** A result as it is kept: a viewer takes its data away. */
interface Kept {
  missing: readonly ProjectPath[]
  bytes: number
  pages: {
    previews: readonly Preview[]
    errors: readonly Diagnostic[]
    lines: PageLines | null
  } | null
  why: NoPages | null
}
interface State {
  snapshot: ProjectSnapshot
  files: SourceFile[]
}

export function createPastBuilds({
  loan,
  blobs,
  history,
  around,
  files,
  previewOptions,
}: PastBuildsOptions): PastBuilds {
  const store = createStore<PastState>({
    results: new Map(),
    building: null,
    nearest: new Map(),
    lastNow: null,
    previous: [],
  })
  /** The oldest use first. */
  const kept = new Map<Moment, Kept>()
  const previews = new Map<Moment, PreviewController>()
  let wanted: readonly Moment[] = []
  let now: Moment | null = null
  let lastNow: Moment | null = null
  /** Moments for which nobody looks any further. */
  const givenUp = new Set<Moment>()
  let isClosed = false

  let scheduler: Scheduler | null = null
  /** What the scheduler has, and whether it has built anything else before. */
  let loaded: {
    snapshot: ProjectSnapshot
    engine: unknown
    name: string
  } | null = null
  /** The one that is being built. `isNow` was the present one at its start. */
  let current: {
    moment: Moment
    isNow: boolean
    abort: AbortController
  } | null = null
  let isRunning = false

  function set(changes: Partial<PastState>) {
    if (!isClosed) store.set(changes)
  }

  /** What could take the place of a state that does not build. */
  const insteadOf = (moment: Moment) =>
    around(moment)
      .filter((other) => other !== moment)
      .slice(0, maxTries)

  /** The next one to try for a wanted one. The best one that builds ends it. */
  function searching(): Moment | null {
    for (const moment of wanted) {
      const why = kept.get(moment)?.why
      if (!why || !canSearch(why) || givenUp.has(moment)) continue
      const next = insteadOf(moment).find((other) => !kept.get(other)?.why)
      if (next !== undefined && !kept.has(next)) return next
    }
    return null
  }

  function nearestTo(moment: Moment) {
    const others = insteadOf(moment)
    const found = givenUp.has(moment)
      ? others.find((other) => kept.get(other)?.pages)
      : others.find((other) => !kept.get(other)?.why)
    const isSearching = found !== undefined && !kept.has(found)
    return { moment: isSearching ? null : (found ?? null), isSearching }
  }

  const isWanted = (moment: Moment) =>
    wanted.includes(moment) || searching() === moment

  /** Brings the state in line with what is kept and wanted. */
  function show() {
    if (isClosed) return
    const nearest = new Map<Moment, ReturnType<typeof nearestTo>>()
    const shown = new Set(wanted)
    if (now === null) lastNow = null
    else if (lastNow !== null && !kept.has(now)) shown.add(lastNow)
    for (const moment of shown) {
      const why = kept.get(moment)?.why
      if (why && canSearch(why)) nearest.set(moment, nearestTo(moment))
    }
    for (const { moment } of nearest.values())
      if (moment !== null) shown.add(moment)

    const results = new Map<Moment, PastResult>()
    for (const moment of shown) {
      const result = kept.get(moment)
      if (!result) continue
      const { missing, pages, why } = result
      // Used last, so dropped last.
      kept.delete(moment)
      kept.set(moment, result)
      if (pages) {
        const { lines, errors } = pages
        const preview = previewOf(moment, pages.previews)
        results.set(moment, { type: "pages", missing, preview, lines, errors })
      } else results.set(moment, { type: "none", missing, why: why! })
    }
    makeRoom(shown)

    for (const [moment, preview] of previews) {
      if (results.get(moment)?.type === "pages") continue
      previews.delete(moment)
      previous.push(preview)
    }
    // Two can be on the screen, one on each side.
    const old = previous.splice(0, Math.max(0, previous.length - 2))
    set({ results, nearest, lastNow, previous: [...previous] })
    for (const preview of old) preview.dispose()
  }
  const previous: PreviewController[] = []

  function previewOf(moment: Moment, data: readonly Preview[]) {
    const known = previews.get(moment)
    if (known) return known
    const play = () => {
      for (const preview of data) controller.show(structuredClone(preview))
    }
    const controller = createPreview({
      ...previewOptions(moment),
      onNeedFull: play,
    })
    previews.set(moment, controller)
    play()
    return controller
  }

  function makeRoom(shown: ReadonlySet<Moment>) {
    // Those without pages are small, and a search has to remember them.
    const large = [...kept].filter(([, { pages }]) => pages)
    let count = large.length
    let bytes = large.reduce((sum, [, result]) => sum + result.bytes, 0)
    for (const [moment, result] of large) {
      if (count <= maxKept && bytes <= maxBytes) return
      if (shown.has(moment)) continue
      kept.delete(moment)
      count--
      bytes -= result.bytes
    }
  }

  function next(): Moment | null {
    const isDone = (moment: Moment) => {
      const result = kept.get(moment)
      return result && result.pages?.lines !== null
    }
    return wanted.find((moment) => !isDone(moment)) ?? searching()
  }

  function keep(moment: Moment, result: Kept) {
    kept.set(moment, result)
    if (current?.isNow) lastNow = moment
  }

  async function run() {
    if (isRunning) return
    isRunning = true
    try {
      for (;;) {
        const moment = isClosed ? null : next()
        if (moment === null) break
        const abort = new AbortController()
        const { signal } = abort
        current = { moment, isNow: moment === now, abort }
        set({ building: { moment, stage: "queued" } })
        try {
          const result = await build(moment, signal)
          if (result && !signal.aborted) keep(moment, result)
        } catch (error) {
          if (signal.aborted || isClosed) continue
          console.error("An older state could not be built:", error)
          const failure = { reason: "crash" as const, detail: String(error) }
          kept.set(
            moment,
            none({
              type: "failed",
              failure: { failure, offers: [] },
              engine: loaded?.name ?? "",
            })
          )
        } finally {
          current = null
        }
        show()
      }
    } finally {
      isRunning = false
      set({ building: null })
    }
  }

  const stage = (stage: PastStage) => {
    const { building } = store.getState()
    if (building && building.stage !== stage)
      set({ building: { ...building, stage } })
  }

  /** Null if it was stopped. */
  async function build(
    moment: Moment,
    signal: AbortSignal
  ): Promise<Kept | null> {
    const read = await readState(moment, signal)
    if (signal.aborted) return null
    if ("why" in read) return none(read.why, read.missing)
    const { state, missing } = read
    const { requirement } = state.snapshot

    const live = loan.live(state.snapshot)
    if (live) {
      const result = await takeLive(moment, live, state, missing, signal)
      if (result || signal.aborted) return result
    }

    stage("loading")
    const choice = await loan.choose(requirement)
    if (signal.aborted) return null
    const { chosen: engine, alternatives } = choice
    if (!engine) {
      const { language } = requirement
      return none({ type: "no-engine", choice, language }, missing)
    }
    let isFresh = false
    if (
      scheduler &&
      loaded?.engine === engine.driver &&
      sameRequirement(loaded.snapshot.requirement, requirement)
    ) {
      scheduler.edit(diffSnapshots(loaded.snapshot, state.snapshot))
    } else {
      isFresh = true
      scheduler = await loan.start({
        engine,
        alternatives,
        project: state.snapshot,
      })
    }
    if (!scheduler) throw new Error("Something else builds now")
    const { name } = engine.info
    loaded = { snapshot: state.snapshot, engine: engine.driver, name }
    if (signal.aborted) return null

    let built = await compile(scheduler, signal)
    // What is left of another state can be the reason.
    if (built && !built.isGood && !isFresh && !signal.aborted) {
      await loan.start({ engine, alternatives, project: state.snapshot })
      built = await compile(scheduler, signal)
    }
    if (!built) return null
    return finish(
      moment,
      built,
      scheduler,
      state,
      missing,
      () => !signal.aborted
    )
  }

  /** What was there at that moment, with all its files. */
  async function readState(
    moment: Moment,
    signal: AbortSignal
  ): Promise<
    | { state: State; missing: ProjectPath[] }
    | { why: NoPages; missing: ProjectPath[] }
  > {
    const project = history()?.projectAt(moment)
    if (!project) return { why: { type: "empty" }, missing: [] }
    try {
      if (project.view.files.length === 0)
        return { why: { type: "empty" }, missing: [] }
      const until = Date.now() + fileWaitMs
      for (;;) {
        const arrival = nextArrival()
        const result = await takeSnapshot(project, blobs, loaded?.snapshot)
        const lacks = result.problems.flatMap(({ path, problem }) =>
          problem === "missing" ? [path] : []
        )
        const left = until - Date.now()
        if (arrival && lacks.length > 0 && left > 0 && !signal.aborted) {
          stage("files")
          const isMore = await arrival.within(left, signal)
          if (isMore && !signal.aborted) continue
        }
        arrival?.stop()
        if (!result.ok) {
          const why = { type: "project" as const, problem: result.problem }
          return { why, missing: lacks }
        }
        const files = project.view.files.flatMap(({ id, kind, path }) =>
          kind === "text" ? [{ id, path, text: project.textOf(id)! }] : []
        )
        return { state: { snapshot: result.snapshot, files }, missing: lacks }
      }
    } finally {
      project.close()
      project.doc.destroy()
    }
  }

  /** Listens at once, so that nothing that comes meanwhile is missed. */
  function nextArrival() {
    if (!files) return null
    let hasCome = false
    let onCome = () => {}
    const stop = files.subscribe(() => {
      hasCome = true
      onCome()
    })
    return {
      stop,
      within: (ms: number, signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          const end = () => {
            clearTimeout(timer)
            signal.removeEventListener("abort", end)
            stop()
            resolve(hasCome)
          }
          const timer = setTimeout(end, ms)
          signal.addEventListener("abort", end)
          onCome = end
          if (hasCome || signal.aborted) end()
        }),
    }
  }

  interface Built {
    previews: Preview[]
    errors: Diagnostic[]
    failure: SchedulerFailure | null
    isGood: boolean
  }

  /** The pages of the live preview, if they are of this very text. */
  async function takeLive(
    moment: Moment,
    live: Scheduler,
    state: State,
    missing: ProjectPath[],
    signal: AbortSignal
  ): Promise<Kept | null> {
    const { revision } = live.getState()
    const isCurrent = () =>
      !signal.aborted && live.getState().revision === revision
    try {
      const built = await collect(live, signal)
      if (!built?.isGood || !isCurrent()) return null
      return await finish(moment, built, live, state, missing, isCurrent)
    } finally {
      loan.giveBack()
    }
  }

  function compile(scheduler: Scheduler, signal: AbortSignal) {
    const stop = scheduler.subscribe(() => {
      const { status, stage: at } = scheduler.getState()
      if (status === "opening") stage("loading")
      else if (status === "compiling") stage(at ?? "running")
    })
    const cancel = () => scheduler.cancel()
    signal.addEventListener("abort", cancel)
    const built = collect(scheduler, signal)
    scheduler.compile()
    return built.finally(() => {
      stop()
      signal.removeEventListener("abort", cancel)
    })
  }

  /** Waits for all pages of the present text. Null if it was stopped. */
  async function collect(
    scheduler: Scheduler,
    signal: AbortSignal
  ): Promise<Built | null> {
    const { revision } = scheduler.getState()
    let previews: Preview[] = []
    let hasBitmaps = false
    const detach = scheduler.attachViewer(({ output, revision: of }) => {
      if (output.kind === "bitmap-pages") {
        for (const { image } of output.pages) image?.bitmap.close()
        hasBitmaps = true
        return
      }
      if (of !== revision) return
      if (output.kind === "pdf" || output.full) previews = []
      previews.push(output)
    })
    try {
      const state = await settled(scheduler, revision, () => previews, signal)
      if (!state || signal.aborted) return null
      const { items, revision: of } = state.diagnostics
      const errors = items.filter(
        ({ severity }) => severity === "error" && of === revision
      )
      const { failure } = state
      if (hasBitmaps && !failure) {
        // They belong to the engine, which goes on to another state.
        const { data } = await scheduler.export()
        if (data) previews = [{ kind: "pdf", data }]
      }
      const isGood =
        !failure && state.result?.ok === true && previews.length > 0
      return { previews, errors, failure, isGood }
    } catch (error) {
      if (signal.aborted) return null
      throw error
    } finally {
      detach()
    }
  }
  /** Finds the lines on the pages that are now there. */
  async function finish(
    moment: Moment,
    { previews: data, errors, failure }: Built,
    scheduler: Scheduler,
    { snapshot, files }: State,
    missing: ProjectPath[],
    isCurrent: () => boolean
  ): Promise<Kept | null> {
    if (data.length === 0) {
      return none(
        failure
          ? {
              type: "failed",
              failure,
              engine: scheduler.getState().engine.info.name,
            }
          : { type: "errors", errors },
        missing
      )
    }
    const pages = { previews: data, errors, lines: null }
    const result = { missing, pages, why: null, bytes: sizeOf(data) }
    // What takes the place of another needs no marks.
    if (!wanted.includes(moment) && !current?.isNow) return result
    // The pages can be read while their lines are looked for.
    keep(moment, result)
    show()
    const preview = previews.get(moment)
    let lines: PageLines | null
    try {
      const { main, language } = snapshot.requirement
      const { methods } = scheduler.getState()
      const hasJumps =
        methods.includes("sourceToPage") && methods.includes("pageToSource")
      const texts = (await preview?.texts()) ?? []
      lines = await findLines({
        language,
        main,
        files,
        texts,
        jumps: hasJumps ? scheduler : null,
        isCurrent,
      })
    } catch (error) {
      // The pages are there all the same.
      console.warn("The lines were not found on the pages:", error)
      lines = new Map()
    }
    if (!lines) {
      // Whoever comes back to it wants its marks too.
      kept.delete(moment)
      return null
    }
    return { ...result, pages: { ...pages, lines } }
  }

  const onOnline = () => {
    for (const [moment, { why }] of kept) {
      if (why?.type === "failed" || why?.type === "no-engine")
        kept.delete(moment)
    }
    show()
    void run()
  }
  addEventListener("online", onOnline)

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    want(moments, present) {
      if (isClosed) return
      wanted = moments
      now = present
      for (const moment of givenUp)
        if (!moments.includes(moment)) givenUp.delete(moment)
      show()
      // While people write, the present one is never the latest for long. If it
      // were dropped each time, it would never be finished.
      const isStillNow = current?.isNow && present !== null
      if (current && !isStillNow && !isWanted(current.moment))
        current.abort.abort()
      void run()
    },
    retry(moment) {
      kept.delete(moment)
      givenUp.delete(moment)
      // Whatever it was, it does not go on.
      loaded = null
      show()
      void run()
    },
    stopSearch(moment) {
      givenUp.add(moment)
      show()
      if (current && !isWanted(current.moment)) current.abort.abort()
    },
    close() {
      isClosed = true
      removeEventListener("online", onOnline)
      current?.abort.abort()
      loan.close()
      for (const preview of [...previews.values(), ...previous])
        preview.dispose()
      previews.clear()
      kept.clear()
    },
  }
}

const none = (why: NoPages, missing: readonly ProjectPath[] = []): Kept => ({
  missing,
  bytes: 0,
  pages: null,
  why,
})

/** Another state can build if the reason is in the document. */
const canSearch = (why: NoPages) =>
  why.type === "errors" ||
  why.type === "project" ||
  (why.type === "failed" && why.failure.failure.reason !== "missing")

/** Until this text is built, or never will be. Null if it was stopped. */
function settled(
  scheduler: Scheduler,
  revision: number,
  previews: () => readonly Preview[],
  signal: AbortSignal
): Promise<SchedulerState | null> {
  return new Promise((resolve) => {
    let hasStarted = false
    const look = () => {
      const state = scheduler.getState()
      const { status, result } = state
      if (signal.aborted) return end(null)
      if (status === "compiling" || status === "opening") hasStarted = true
      if (status === "closed" || state.revision !== revision) return end(null)
      if (status === "failed") return end(state)
      if (status !== "idle" || !(hasStarted || previews().length > 0)) return
      end(result?.revision === revision ? state : null)
    }
    const end = (state: SchedulerState | null) => {
      stop()
      signal.removeEventListener("abort", look)
      resolve(state)
    }
    const stop = scheduler.subscribe(look)
    // Closing it tells nobody.
    signal.addEventListener("abort", look)
    queueMicrotask(look)
  })
}

const sizeOf = (value: unknown): number => {
  if (ArrayBuffer.isView(value)) return value.byteLength
  if (typeof value === "string") return 2 * value.length
  if (Array.isArray(value))
    return value.reduce((sum, one) => sum + sizeOf(one), 0)
  if (value && typeof value === "object") return sizeOf(Object.values(value))
  return 8
}

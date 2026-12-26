import {
  chooseEngine,
  probeEngine,
  type Engine,
  type EngineChoice,
  type EngineOffer,
  type EnginePlace,
  type EngineRef,
} from "@unitex/compiler-api/choose-engine"
import { createMemoryCache } from "@unitex/compiler-api/cache"
import {
  createScheduler,
  type Scheduler,
  type SchedulerState,
  type View,
} from "@unitex/compiler-api/scheduler"
import type {
  CommandInfo,
  CompilerDriver,
  Diagnostic,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import { createPreview, type PreviewController } from "@unitex/preview"
import {
  diffSnapshots,
  sameRequirement,
  takeSnapshot,
  type BlobProblem,
  type BlobStore,
  type Bytes,
  type Project,
  type ProjectSnapshot,
  type Target,
} from "@unitex/project-model"

import { latexHints } from "./latex-engine.ts"
import { createStore, type Store } from "./store.ts"

/** An engine that this machine or its server has. */
export interface AvailableEngine {
  /** For people, also when the engine does not answer. */
  name: string
  driver: CompilerDriver
  place: EnginePlace
  /** Only used where the person turned such engines on. */
  isExperimental?: boolean
}

export interface CompileState {
  /** The chosen preview uses LuaLaTeX for a document written for another engine. */
  luaMismatch: boolean
  /** Why the project itself cannot be built, whatever the engine. */
  problem: "meta" | "target" | "main" | null
  /** For the live preview. Null while the engines are being asked. */
  choice: EngineChoice | null
  /** For the PDF that people keep, which can be another engine. */
  finalChoice: EngineChoice | null
  /** Null while nothing can build. */
  live: SchedulerState | null
  /** Binary files whose content is missing or damaged. */
  fileProblems: readonly BlobProblem[]
}

export interface FinalPdf {
  /** Null if the errors leave nothing to show. */
  data: Bytes | null
  diagnostics: Diagnostic[]
  engine: EngineOffer
}

export interface CompileSessionOptions {
  project: Project
  blobs: BlobStore
  engines: readonly AvailableEngine[]
  /** This person's choice of engine for the preview. */
  override: EngineRef | null
  /** This person wants engines that are experimental, on this device. */
  hasExperiments: boolean
  /** This person lets the document run programs, on this computer. */
  shellEscape: boolean
  onPageClick: (location: PageLocation) => void
  onOpenLink: (url: string) => void
}

/** Builds one open project: the live preview, and PDFs when asked. */
export interface CompileSession extends Store<CompileState> {
  readonly preview: PreviewController
  /** What the project needs. Null if nothing valid says so. */
  target(): Target | null
  setOverride(override: EngineRef | null): void
  setShellEscape(isAllowed: boolean): void
  setExperiments(isOn: boolean): void
  /** Asks every engine again, also those that worked. */
  lookForEngines(): void
  /** Looks again for binary files that were missing. */
  lookForFiles(): void
  /** Builds now, also after a failure. */
  build(): void
  /** Stops the running build. The next edit starts one again. */
  stop(): void
  /**
   * Rejects with a `CompilerError`, or with any other error if there is no
   * engine for it.
   */
  exportPdf(): Promise<FinalPdf>
  showInPreview(location: SourceLocation): Promise<void>
  sourceOf(location: PageLocation): Promise<SourceLocation | null>
  /** What the document of the last build defines. Empty if nobody knows. */
  commands(): Promise<CommandInfo[]>
  /** The caret rests here, so the next key probably changes this place. */
  prepare(location: SourceLocation): void
  close(): void
}

/**
 * The first build downloads the engine, and packages one by one, which takes a
 * minute on a slow connection. An endless loop in the document takes all of it,
 * unless someone stops it or edits the text: see `patienceMs` of the scheduler.
 */
const LIVE_MS = 180_000
const FINAL_MS = 300_000

export function createCompileSession({
  project,
  blobs,
  engines,
  override,
  hasExperiments,
  shellEscape,
  onPageClick,
  onOpenLink,
}: CompileSessionOptions): CompileSession {
  const store = createStore<CompileState>({
    luaMismatch: false,
    problem: null,
    choice: null,
    finalChoice: null,
    live: null,
    fileProblems: [],
  })
  let live: Scheduler | null = null
  let final: Scheduler | null = null
  let detachViewer = () => {}
  let view: View = {}
  let isClosed = false

  /** What the live scheduler has. */
  let snapshot: ProjectSnapshot | null = null
  let isStale = true
  let reading: Promise<void> | null = null
  let mustChoose = true
  /** The user stopped the build before there was an engine for it. */
  let isStopped = false
  const probes = new Map<AvailableEngine, Promise<Engine>>()
  /** A PDF of a text that was built before comes at once. */
  const cache = createMemoryCache(3)

  function set(changes: Partial<CompileState>) {
    if (!isClosed) store.set(changes)
  }

  const preview = createPreview({
    onNeedFull: attachViewer,
    drawPages: async (pages, scale) => live?.drawPages(pages, scale) ?? [],
    onView: (next) => {
      view = next
      live?.setView(next)
    },
    onPageClick,
    onOpenLink,
  })

  function attachViewer() {
    detachViewer()
    detachViewer =
      live?.attachViewer(({ output }) => preview.show(output)) ?? (() => {})
  }

  function stopLive() {
    detachViewer()
    void live?.close()
    live = null
  }

  /**
   * Brings the schedulers up to the project's present state. One at a time and
   * in order, because reading binary files takes a while.
   */
  function follow(): Promise<void> {
    isStale = true
    reading ??= readUntilCurrent()
    return reading
  }

  async function readUntilCurrent() {
    try {
      while (isStale && !isClosed) {
        isStale = false
        await readProject()
      }
    } finally {
      // Right here, not in a later step: a change in between would be missed.
      reading = null
    }
  }

  async function readProject() {
    const before = snapshot
    const result = await takeSnapshot(project, blobs, before ?? undefined)
    if (isClosed) return
    if (!sameProblems(result.problems, store.getState().fileProblems)) {
      set({ fileProblems: result.problems })
    }
    if (!result.ok) {
      stopLive()
      snapshot = null
      mustChoose = true
      return set({ problem: result.problem, luaMismatch: false, live: null })
    }
    const now = result.snapshot
    const isSame =
      before && sameRequirement(before.requirement, now.requirement)
    snapshot = now
    if (isSame && !mustChoose) {
      const { choice, luaMismatch } = store.getState()
      const differs = luaDiffers(choice?.chosen, now)
      if (differs !== luaMismatch) set({ luaMismatch: differs })
      return live?.edit(diffSnapshots(before, now))
    }
    if (store.getState().problem) set({ problem: null })
    mustChoose = false
    await choose(now)
  }

  /** Asks each engine once, and again if it could not answer. */
  function probeAll(language: string): Promise<Engine[]> {
    return Promise.all(
      engines
        .filter(({ driver }) => driver.language === language)
        .filter(({ isExperimental }) => hasExperiments || !isExperimental)
        .map((engine) => {
          const known = probes.get(engine)
          if (known) return known
          const probe = probeEngine(engine.driver, engine.place)
          probes.set(engine, probe)
          void probe.then(({ probe }) => {
            if (!probe.ok || probe.info.missing.length > 0) {
              probes.delete(engine)
            }
          })
          return probe
        })
    )
  }

  /** An engine that is remembered, but not offered now. */
  const isOff = ({ id, place }: EngineRef) =>
    !hasExperiments &&
    engines.some(
      (engine) =>
        engine.isExperimental &&
        engine.driver.id === id &&
        engine.place === place
    )

  async function choose(project: ProjectSnapshot) {
    const { requirement } = project
    const probed = await probeAll(requirement.language)
    // An edit in the meantime starts another round, with the newer text.
    if (isClosed) return
    const choice = chooseEngine({
      requirement,
      slot: "live",
      engines: probed,
      override: override && isOff(override) ? null : override,
    })
    const finalChoice = chooseEngine({
      requirement,
      slot: "final",
      engines: probed,
    })
    const { chosen: engine, alternatives } = choice
    if (!engine) {
      stopLive()
      return set({ choice, finalChoice, luaMismatch: false, live: null })
    }
    const luaMismatch = luaDiffers(engine, project)
    if (live) {
      set({ choice, finalChoice, luaMismatch })
      return live.restart({ engine, alternatives, project })
    }
    live = createScheduler({
      engine,
      alternatives,
      project,
      build: { shellEscape, clean: false, timeoutMs: LIVE_MS },
      mode: "auto",
    })
    live.setView(view)
    const scheduler = live
    scheduler.subscribe(() => {
      if (scheduler === live) set({ live: scheduler.getState() })
    })
    set({ choice, finalChoice, luaMismatch, live: scheduler.getState() })
    attachViewer()
    if (isStopped) live.cancel()
    isStopped = false
  }

  function chooseAgain() {
    mustChoose = true
    void follow()
  }

  /** What failed for lack of a connection can work now. */
  const onOnline = () => {
    const { live: running, choice } = store.getState()
    if (running?.failure) live?.compile()
    else if (choice?.problem) chooseAgain()
  }

  const stopFollowing = project.onChange(() => void follow())
  addEventListener("online", onOnline)
  void follow()

  return {
    preview,
    getState: store.getState,
    subscribe: store.subscribe,

    target: () => project.view.target,
    setOverride(next) {
      override = next
      chooseAgain()
    },

    setShellEscape(isAllowed) {
      if (isAllowed === shellEscape) return
      shellEscape = isAllowed
      // A scheduler keeps the options that it started with.
      stopLive()
      chooseAgain()
    },

    setExperiments(isOn) {
      hasExperiments = isOn
      chooseAgain()
    },

    lookForEngines() {
      probes.clear()
      chooseAgain()
    },

    lookForFiles() {
      const { fileProblems } = store.getState()
      if (reading || fileProblems.length > 0) void follow()
    },

    build() {
      isStopped = false
      if (live) live.compile()
      else chooseAgain()
    },
    stop() {
      if (live) live.cancel()
      else isStopped = true
    },

    async exportPdf() {
      await follow()
      const { choice, finalChoice } = store.getState()
      const engine = finalChoice?.chosen
      if (live && engine && isSameEngine(engine, choice?.chosen)) {
        // It has done most of the work. Another one of the same would take
        // twice the memory, and start from nothing.
        const { data, diagnostics } = await live.export()
        return { data, diagnostics, engine }
      }
      const result = await takeSnapshot(project, blobs, snapshot ?? undefined)
      if (!engine || !result.ok) throw new Error("Nothing can build a PDF")
      final = createScheduler({
        engine,
        alternatives: [],
        project: result.snapshot,
        build: { shellEscape, clean: false, timeoutMs: FINAL_MS },
        mode: "manual",
        cache,
      })
      const scheduler = final
      try {
        const { data, diagnostics } = await scheduler.export()
        return { data, diagnostics, engine }
      } finally {
        // A second engine takes a lot of memory for something so rare.
        void scheduler.close()
        final = null
      }
    },

    async showInPreview(location) {
      const [box] = (await live?.sourceToPage(location)) ?? []
      if (box && !isClosed) preview.showLocation(box)
    },
    sourceOf: async (location) => live?.pageToSource(location) ?? null,
    commands: async () => live?.commands() ?? [],
    prepare: (location) => void live?.prepare(location),

    close() {
      isClosed = true
      stopFollowing()
      removeEventListener("online", onOnline)
      stopLive()
      void final?.close()
      preview.dispose()
    },
  }
}

const isSameEngine = (a: EngineOffer, b: EngineOffer | null | undefined) =>
  a.driver === b?.driver && a.place === b.place

const sameProblems = (a: readonly BlobProblem[], b: readonly BlobProblem[]) =>
  a.length === b.length &&
  a.every(({ file, problem, path }, i) => {
    const other = b[i]!
    return (
      file === other.file && problem === other.problem && path === other.path
    )
  })

function luaDiffers(
  engine: EngineOffer | null | undefined,
  { requirement, files }: ProjectSnapshot
) {
  if (
    engine?.place !== "browser" ||
    engine.driver.id !== "rtex" ||
    requirement.language !== "latex"
  )
    return false
  if (requirement.engine !== "lualatex") return true
  const main = files.find(({ path }) => path === requirement.main)?.content
  return main?.kind === "text" && latexHints(main.text).needsOther
}

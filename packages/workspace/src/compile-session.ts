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
  type SchedulerSetup,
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
  type Requirement,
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
  /**
   * The same for older states, if `driver` keeps something between builds that
   * is only for the present one, such as a folder.
   */
  past?: CompilerDriver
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
  /** Lends the engine to build older states. One at a time. */
  lend(): EngineLoan
  close(): void
}

/**
 * Builds something else in place of the live preview. An engine can take 2 GB,
 * so there are never two: the live one ends when `start` is first called, and
 * starts again after `close`. Its last pages stay in `preview`.
 */
export interface EngineLoan {
  /** Which engine a project gets. As for the live preview, if it can. */
  choose(requirement: Requirement): Promise<EngineChoice>
  /** Aborted when nothing can be built any more, whoever ended it. */
  readonly ended: AbortSignal
  /**
   * The live scheduler, if it has built exactly this and still runs. Its viewer
   * is the borrower's until `giveBack` or `close`.
   */
  live(project: ProjectSnapshot): Scheduler | null
  giveBack(): void
  /**
   * The first call opens the engine, once the live one is gone. Later ones start
   * again with something else. It builds only when told to. Null after `close`.
   */
  start(setup: Omit<SchedulerSetup, "build">): Promise<Scheduler | null>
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
  /** Older states are being built, so there is no live engine. */
  let isLent = false
  /** The one open loan. */
  let loan: EngineLoan | null = null
  let lent: Scheduler | null = null
  /** Engines that end. The next one waits for them. */
  let ending: Promise<unknown> = Promise.resolve()
  /** A PDF that is being made. */
  let exporting: Promise<unknown> = Promise.resolve()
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
    if (live) ending = Promise.allSettled([ending, live.close()])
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

  async function choose(project: ProjectSnapshot) {
    const { requirement } = project
    const probed = await probeAll(requirement.language)
    // An edit in the meantime starts another round, with the newer text.
    if (isClosed) return
    const choice = chooseEngine({
      requirement,
      slot: "live",
      engines: probed,
      override,
    })
    const { chosen: engine, alternatives } = choice
    const finalChoice = chooseFinal(requirement, probed, engine)
    if (!engine) {
      stopLive()
      return set({ choice, finalChoice, luaMismatch: false, live: null })
    }
    const luaMismatch = luaDiffers(engine, project)
    if (live) {
      set({ choice, finalChoice, luaMismatch })
      return live.restart({ engine, alternatives, project })
    }
    if (isLent) {
      mustChoose = true
      return set({ choice, finalChoice, luaMismatch, live: null })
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
    let lacks = false
    scheduler.subscribe(() => {
      if (scheduler !== live) return
      const state = scheduler.getState()
      set({ live: state })
      const { failure, result } = state
      if (!failure && !result) return
      const now = failure?.failure.reason === "missing"
      if (now !== lacks) void askAgain()
      lacks = now
    })
    set({ choice, finalChoice, luaMismatch, live: scheduler.getState() })
    attachViewer()
    if (isStopped) live.cancel()
    isStopped = false
  }

  /**
   * Some engines only know that they lack something once they have tried. The
   * preview stays as it is, and offers others.
   */
  async function askAgain() {
    const engine = store.getState().choice?.chosen
    for (const known of probes.keys())
      if (isSameEngine(known, engine)) probes.delete(known)
    const { requirement } = snapshot!
    const engines = await probeAll(requirement.language)
    const { choice } = store.getState()
    // Otherwise a newer choice has asked too.
    if (!engine || choice?.chosen !== engine) return
    const { alternatives, unavailable } = chooseEngine({
      requirement,
      slot: "live",
      engines,
      override: { id: engine.driver.id, place: engine.place },
    })
    const finalChoice = chooseFinal(requirement, engines, engine)
    set({ choice: { ...choice, alternatives, unavailable }, finalChoice })
  }

  function chooseAgain() {
    mustChoose = true
    void follow()
  }

  async function makePdf(): Promise<FinalPdf> {
    await ending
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
  }

  /** Programs may run for an old state only if they may for the present one. */
  const buildOfOld = () => ({ shellEscape, clean: true, timeoutMs: LIVE_MS })

  const ofPast = (offer: EngineOffer): EngineOffer => {
    const engine = engines.find((engine) => isSameEngine(offer, engine))
    return engine?.past ? { ...offer, driver: engine.past } : offer
  }

  function lend(): EngineLoan {
    loan?.close()
    const end = new AbortController()
    /** The live scheduler has another viewer than the editor's. */
    let isBorrowed = false
    const giveBack = () => {
      if (!isBorrowed) return
      isBorrowed = false
      if (live) attachViewer()
    }
    const own: EngineLoan = {
      ended: end.signal,
      async choose(requirement) {
        const engines = await probeAll(requirement.language)
        const ask = (override: EngineRef | null) =>
          chooseEngine({ requirement, slot: "live", engines, override })
        const choice = ask(override)
        // It is of the project now, which can have had another language.
        return choice.chosen ? choice : ask(null)
      },
      live(project) {
        const state = live?.getState()
        const isDone =
          loan === own &&
          !isLent &&
          !reading &&
          snapshot !== null &&
          state?.status === "idle" &&
          state.result?.ok === true &&
          state.result.revision === state.revision
        const isSame =
          isDone &&
          sameRequirement(snapshot!.requirement, project.requirement) &&
          diffSnapshots(snapshot!, project).length === 0
        if (!isSame) return null
        isBorrowed = true
        return live
      },
      giveBack,
      async start(setup) {
        if (loan !== own) return null
        const engine = ofPast(setup.engine)
        const alternatives = setup.alternatives.map(ofPast)
        setup = { ...setup, engine, alternatives }
        if (lent) {
          lent.restart({ ...setup, build: buildOfOld() })
          return lent
        }
        await exporting
        if (loan !== own || isClosed) return null
        isLent = true
        mustChoose = true
        stopLive()
        set({ live: null })
        await ending
        if (loan !== own || isClosed) return null
        lent = createScheduler({
          ...setup,
          build: buildOfOld(),
          mode: "manual",
        })
        return lent
      },
      close() {
        if (loan !== own) return
        // Before anyone else can borrow it. The borrower may not be done yet.
        giveBack()
        loan = null
        end.abort()
        if (lent) ending = Promise.allSettled([ending, lent.close()])
        lent = null
        if (!isLent) return
        void ending.then(() => {
          // Another one can have been opened since.
          if (loan || isClosed) return
          isLent = false
          chooseAgain()
        })
      },
    }
    loan = own
    return own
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
      lent?.restart({ build: buildOfOld() })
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

    exportPdf() {
      const pdf = makePdf()
      exporting = pdf.catch(() => {})
      return pdf
    },

    async showInPreview(location) {
      const [box] = (await live?.sourceToPage(location)) ?? []
      if (box && !isClosed) preview.showLocation(box)
    },
    sourceOf: async (location) => live?.pageToSource(location) ?? null,
    commands: async () => live?.commands() ?? [],
    prepare: (location) => void live?.prepare(location),
    lend,

    close() {
      loan?.close()
      isClosed = true
      stopFollowing()
      removeEventListener("online", onOnline)
      stopLive()
      void final?.close()
      preview.dispose()
    },
  }
}

/**
 * For the PDF that people keep. Of engines that do equally well, the one that
 * already runs, because two at once take a lot of memory.
 */
function chooseFinal(
  requirement: Requirement,
  engines: readonly Engine[],
  running: EngineOffer | null
) {
  const isRunning = (other: Engine) => isSameEngine(other, running)
  return chooseEngine({
    requirement,
    slot: "final",
    engines: [
      ...engines.filter(isRunning),
      ...engines.filter((other) => !isRunning(other)),
    ],
  })
}

const isSameEngine = (
  a: Pick<EngineOffer, "driver" | "place">,
  b: Pick<EngineOffer, "driver" | "place"> | null | undefined
) => a.driver === b?.driver && a.place === b.place

const sameProblems = (a: readonly BlobProblem[], b: readonly BlobProblem[]) =>
  a.length === b.length &&
  a.every(({ file, problem, path }, i) => {
    const other = b[i]!
    return (
      file === other.file && problem === other.problem && path === other.path
    )
  })

/** The engines in the browser that build everything with LuaLaTeX. */
const onlyLua: ReadonlySet<string> = new Set(["rtex", "tex"])

function luaDiffers(
  engine: EngineOffer | null | undefined,
  { requirement, files }: ProjectSnapshot
) {
  if (
    engine?.place !== "browser" ||
    !onlyLua.has(engine.driver.id) ||
    requirement.language !== "latex"
  )
    return false
  if (requirement.engine !== "lualatex") return true
  const main = files.find(({ path }) => path === requirement.main)?.content
  return main?.kind === "text" && latexHints(main.text).needsOther
}

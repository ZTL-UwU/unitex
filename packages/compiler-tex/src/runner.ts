import { targetLine } from "./cursor.ts"
import { CheckpointStore } from "./store.ts"
import type {
  AttachOptions,
  CheckpointId,
  CheckpointInfo,
  CheckpointKind,
  EngineBindings,
  HostSavedState,
  JoinInput,
  LiveEngineApi,
  LiveModule,
  PageEvent,
  ParagraphEvent,
  RecordEvent,
  RestoreOptions,
  SaveResult,
  SourceVersion,
  StaleCheckResult,
  StaleEntry,
  StaleReadInput,
  StateKey,
  StepResult,
  StoreOptions,
  StoreStats,
} from "./types.ts"
import type { JoinRecord } from "./stale.ts"

export interface LineRange {
  minLine: number
  maxLine: number
}

export interface TimelineEntry {
  readonly id: CheckpointId
  readonly kind: CheckpointKind
  readonly pageNumber: number
  readonly linesRead: ReadonlyMap<string, LineRange>
}

export interface RunnerOptions extends Pick<
  AttachOptions,
  "recording" | "auxiliary" | "trustLua"
> {
  readonly args: readonly string[]
  /** Request a base wait after the first input line for preamble edits. */
  readonly savePreamble?: boolean
  /**
   * Maximum elapsed work in ms inside a slow page before taking a tick
   * checkpoint. Set to 0 to disable tick checkpoints. Default: 25.
   */
  readonly slowPageIntervalMs?: number
  /**
   * Elapsed work in ms before the first tick checkpoint on a page, so fast
   * pages (~30–40 ms) do not emit a redundant tick right before shipout.
   * Defaults to 300 ms outside the cursor neighborhood.
   */
  readonly slowPageFirstTickMs?: number
  readonly store?: StoreOptions
  readonly onPage?: (page: PageEvent) => void
  /**
   * Comes before the page is complete, so nothing has checked yet whether it
   * read a stale name. Drop what it shows if a later step is `stale`.
   */
  readonly onParagraph?: (paragraph: ParagraphEvent) => void
  readonly onRecord?: (record: RecordEvent) => void
  /**
   * Called while the engine works. True asks for a pause at the next command,
   * without a checkpoint. It may throw to end the run.
   */
  readonly onTick?: () => boolean
  /** Custom high-resolution clock (defaults to `performance.now`). */
  readonly now?: () => number
}

export interface StepOutcome {
  /** A rejected step exposes no page, writes or checkpoint. Restore before retrying. */
  readonly stale?: Extract<StaleCheckResult, { ok: false }>
  readonly result: StepResult
  readonly pages: readonly PageEvent[]
  /** Not checked for stale names before their page is, as in `onParagraph`. */
  readonly paragraphs: readonly ParagraphEvent[]
  readonly record?: RecordEvent
  readonly pageLines?: ReadonlyMap<string, LineRange>
  readonly checkpoint?: SaveResult
}

export interface PrepareCursorOptions {
  readonly path: string
  readonly line: number
  /**
   * `"line"` stops directly before `line` (at `line - 1`).
   * `"paragraph"` stops at the blank line preceding the paragraph containing `line`.
   */
  readonly mode?: "line" | "paragraph"
  /** Optional updated sources to apply atomically on restore. */
  readonly sources?: ReadonlyMap<string, SourceVersion>
  /** Maximum replay steps before giving up and returning the best prior checkpoint. */
  readonly maxSteps?: number
}

export interface PrepareCursorResult {
  readonly id: CheckpointId
  readonly restoredFrom: CheckpointId
  readonly exact: boolean
  readonly deliveredLine: number
  readonly restoreMs: number
  readonly replayMs: number
  readonly saveMs: number
  readonly totalMs: number
}

/**
 * Small engine execution layer pairing `luatex.wasm` + `attach()` with
 * `CheckpointStore`.
 *
 * Manages:
 * - Page checkpoints, paragraph/line checkpoints, and <= 25 ms tick checkpoints
 *   inside slow pages.
 * - Active timeline line-range indexing for fast `prepareCursor()`.
 * - Source version updates, branching restores, early-stop joins, and dead
 *   branch pruning.
 */
export class CheckpointRunner {
  private readonly module: LiveModule
  private readonly api: LiveEngineApi
  private readonly registered = new Map<string, SourceVersion>()
  /** Restoring past this class would skip its check of stale names. */
  private readonly store: CheckpointStore
  readonly sources: Map<string, SourceVersion>
  readonly bindings: EngineBindings

  private readonly args: readonly string[]
  private preambleMs = 0
  private readonly slowPageIntervalMs: number
  private readonly slowPageFirstTickMs: number
  private readonly now: () => number
  private readonly userOnPage?: (page: PageEvent) => void
  private readonly userOnParagraph?: (paragraph: ParagraphEvent) => void
  private readonly userOnRecord?: (record: RecordEvent) => void

  private requestBase: boolean
  private started = false
  private currentPageNumber = 0
  private lastCheckpointAt = 0
  /** Until then nothing is saved, because the last save found no room. */
  private savesAgainAt = 0
  private ticksSincePage = 0
  private tickEnabled = true
  /** The tick was for a checkpoint, and not only for a pause. */
  private tickSaves = false
  private lineWatch: ((path: string, line: number) => boolean) | null = null

  // A file may close before the next surviving checkpoint. Keep the greatest
  // line consumed per input across the entire prefix, even after thinning.
  private delivered = new Map<string, number>()
  private blocked = false
  private readonly assigned = new Set<StateKey>()
  private readonly undoRead: () => void

  /** Lines delivered by `sourceLine` since the last saved checkpoint. */
  private pendingLines = new Map<string, LineRange>()
  /** Recorded `linesRead` per checkpoint ID (even for branches not yet spliced). */
  private readonly linesReadByCheckpoint = new Map<
    CheckpointId,
    ReadonlyMap<string, LineRange>
  >()

  private timeline: TimelineEntry[] = []

  private cursorCheckpointId: CheckpointId | null = null
  private cursorIsTemporary = false

  // Per-step event collectors
  private stepPages: PageEvent[] = []
  private stepParagraphs: ParagraphEvent[] = []
  private stepRecord: RecordEvent | undefined = undefined

  constructor(
    m: LiveModule,
    bindings: EngineBindings,
    sources: Map<string, SourceVersion>,
    options: RunnerOptions
  ) {
    this.module = m
    this.bindings = bindings
    this.sources = sources
    this.args = options.args
    this.requestBase = options.savePreamble ?? false
    this.slowPageIntervalMs = options.slowPageIntervalMs ?? 25
    this.slowPageFirstTickMs = options.slowPageFirstTickMs ?? 300
    this.now = options.now ?? (() => performance.now())
    this.userOnPage = options.onPage
    this.userOnParagraph = options.onParagraph
    this.userOnRecord = options.onRecord

    this.refreshSources()
    this.api = bindings.attach(m, {
      sources: this.registered,
      recording: options.recording ?? true,
      auxiliary: options.auxiliary,
      trustLua: options.trustLua,
      onLine: (path, line) => this.handleLine(path, line),
      onPage: (page) => {
        this.currentPageNumber = page.number
        this.stepPages.push(page)
        this.readPaths(page.reads)
      },
      onParagraph: (para) => {
        this.stepParagraphs.push(para)
      },
      onRecord: (record) => {
        this.stepRecord = record
      },
    })

    // Registered line streams bypass FS.read. Any other byte reader
    // (including Lua) invalidates the whole file on change.
    // Before delivery the engine probes the file to open it. Metadata
    // probes after delivery invalidate the entire registered input.
    const close = m.FS.close
    m.FS.close = (stream) => {
      if (this.registered.has(stream.path) && this.delivered.has(stream.path))
        this.delivered.set(stream.path, Infinity)
      return close.call(m.FS, stream)
    }
    const stat = m.FS.stat
    if (stat)
      m.FS.stat = (path, ...args) => {
        const name = m.FS.analyzePath(path).path
        if (this.registered.has(name) && this.delivered.has(name))
          this.delivered.set(name, Infinity)
        return stat.call(m.FS, path, ...args)
      }
    const read = m.FS.read
    if (read)
      m.FS.read = (stream, ...args) => {
        if (this.sources.has(stream.path))
          this.delivered.set(stream.path, Infinity)
        return read.call(m.FS, stream, ...args)
      }
    this.undoRead = () => {
      m.FS.close = close
      if (stat) m.FS.stat = stat
      if (read) m.FS.read = read
    }
    m.tick = () => {
      const pause = options.onTick?.() ? 1 : 0
      // A registered source cannot be saved until its first line has a position.
      if (
        !this.tickEnabled ||
        this.slowPageIntervalMs <= 0 ||
        this.delivered.size === 0 ||
        this.now() < this.savesAgainAt
      ) {
        return pause
      }
      const threshold =
        this.ticksSincePage === 0 &&
        !this.store.nearFocus(this.currentPageNumber)
          ? this.slowPageFirstTickMs
          : this.slowPageIntervalMs
      if (this.now() - this.lastCheckpointAt < threshold) return pause
      this.tickSaves = true
      return 1
    }

    this.store = new CheckpointStore(
      m,
      this.api,
      bindings,
      sources,
      options.store
    )
  }

  private refreshSources() {
    this.registered.clear()
    for (const [path, version] of this.sources)
      if (!version.byteInput) this.registered.set(path, version)
  }

  readOutput(path: string) {
    return this.module.FS.readFile(path)
  }

  /** The state of the inputs now, or at a checkpoint. */
  inputState(id?: CheckpointId): HostSavedState | undefined {
    return id === undefined ? this.api.save() : this.store.hostStateOf(id)
  }

  dispose(): void {
    this.module.tick = undefined
    this.store.dispose()
    this.timeline = []
    this.pendingLines.clear()
    this.linesReadByCheckpoint.clear()
    this.undoRead()
    this.cursorCheckpointId = null
  }

  private stepAuxKeys() {
    return this.stepRecord?.auxLines?.map((line) => line.key) ?? []
  }

  private recordRows() {
    return this.stepRecord?.rows
  }

  private readPaths(paths?: readonly string[]) {
    for (const path of paths ?? [])
      if (!this.delivered.has(path)) this.delivered.set(path, Infinity)
  }

  /** The engine looked for a file that is not there. */
  noteMissing(path: string) {
    if (!this.delivered.has(path)) this.delivered.set(path, Infinity)
  }

  private handleLine(path: string, line: number): boolean {
    if (line > (this.delivered.get(path) ?? 0)) this.delivered.set(path, line)
    const existing = this.pendingLines.get(path)
    if (!existing) {
      this.pendingLines.set(path, { minLine: line, maxLine: line })
    } else {
      if (line < existing.minLine) existing.minLine = line
      if (line > existing.maxLine) existing.maxLine = line
    }
    if (this.requestBase) {
      this.requestBase = false
      return true
    }
    if (this.lineWatch) return this.lineWatch(path, line)
    return false
  }

  private recordTimelineEntry(
    id: CheckpointId,
    kind: CheckpointKind,
    pageNumber: number,
    linesRead: ReadonlyMap<string, LineRange>
  ): void {
    const entry: TimelineEntry = {
      id,
      kind,
      pageNumber,
      linesRead,
    }
    // Insert after parent on timeline (or append if parent is at end).
    const info = this.store.info(id)
    const parentId = info?.parentId ?? null
    if (parentId === null) {
      this.timeline = [entry]
      return
    }
    const idx = this.timeline.findIndex((e) => e.id === parentId)
    if (idx >= 0 && idx === this.timeline.length - 1) {
      this.timeline.push(entry)
    } else if (idx >= 0) {
      // Branching from an earlier point: replace entries after parent until a
      // join splices the kept suffix back in.
      this.timeline.splice(idx + 1, 0, entry)
    } else {
      this.timeline.push(entry)
    }
  }

  /**
   * Advances the engine by one command wait, optionally saving a checkpoint
   * at page, paragraph, line, or 25 ms tick waits.
   */
  step(options?: {
    saveCheckpoints?: boolean
    cursor?: { path: string; line: number }
    savePages?: boolean
    saveTicks?: boolean
    recordOnTimeline?: boolean
  }): StepOutcome {
    if (this.blocked) throw new Error("Restore before retrying a stale read")
    if (this.store.isCorrupted)
      throw new Error("Restore a complete checkpoint before resuming")
    const saveCheckpoints = options?.saveCheckpoints ?? true
    const saveTicks = options?.saveTicks ?? true
    const recordOnTimeline = options?.recordOnTimeline ?? true

    this.stepPages = []
    this.stepParagraphs = []
    this.stepRecord = undefined

    const t0 = this.now()
    if (!this.started) {
      this.lastCheckpointAt = t0
    }
    const prevTick = this.tickEnabled
    this.tickEnabled = saveCheckpoints && saveTicks
    this.tickSaves = false
    let result: StepResult
    try {
      const first = !this.started
      this.started = true
      result = this.api.step(first ? [...this.args] : undefined)
    } finally {
      this.tickEnabled = prevTick
    }
    const elapsedMs = Math.max(0, this.now() - t0)
    if (this.currentPageNumber === 0) this.preambleMs += elapsedMs

    // A command can ship several pages before emitting its single record.
    // Never dispatch speculative output before checking that record and close.
    const current = this.store.current
    const end = result.reason === "end"
    if (
      current !== null &&
      (this.stepPages.length || end) &&
      (this.store.staleNamesAt(current).size ||
        this.store.hasStaleOutputs(current))
    ) {
      const rows = this.recordRows()
      const tail = result.tail
      const closing = [...(tail?.close?.keys ?? []), ...this.stepAuxKeys()]
      const unknown = (end && !tail?.close) || (this.stepPages.length && !rows)
      const keys = unknown
        ? [...this.store.staleNamesAt(current).keys()]
        : [...closing, ...(tail?.auxLines ?? []).map((line) => line.key)]
      const stale = this.checkStaleReads(current, {
        reads: [
          ...this.stepPages.flatMap((p) => p.reads ?? []),
          ...(tail?.reads ?? []),
        ],
        rows: keys.length
          ? [...(rows ?? []), ...keys.map((key) => ({ key, flags: 1 }))]
          : rows,
        missing: [
          ...this.stepPages.flatMap((page) => page.missing),
          ...(tail?.missing ?? []),
        ],
      })
      if (!stale.ok) {
        this.blocked = true
        return {
          result: { reason: "stale", reasons: ["stale"] },
          pages: [],
          paragraphs: [],
          stale,
        }
      }
    }
    if (current !== null && this.store.staleNamesAt(current).size)
      for (const row of this.recordRows() ?? [])
        if (row.flags & 2) this.assigned.add(row.key)
    for (const page of this.stepPages) this.userOnPage?.(page)
    for (const paragraph of this.stepParagraphs)
      this.userOnParagraph?.(paragraph)
    if (this.stepRecord) this.userOnRecord?.(this.stepRecord)

    const pageLines = this.stepPages.length ? this.pendingLines : undefined
    let checkpoint: SaveResult | undefined
    if (saveCheckpoints && result.reason !== "end") {
      // The one after the last page is only for a pause.
      const isAsked =
        result.reasons.includes("explicit") && this.currentPageNumber === 0
      const hasPage =
        this.stepPages.length > 0 || result.reasons.includes("page")
      const hasPara =
        this.stepParagraphs.length > 0 || result.reasons.includes("paragraph")
      const hasLine = result.reasons.includes("line")
      const hasTick = result.reasons.includes("tick") && this.tickSaves

      let kind: CheckpointKind | null = null
      if (options?.cursor) {
        const { path, line } = options.cursor
        if (hasLine && !this.hasDelivered(path, line)) kind = "line"
      } else if (hasPage) kind = options?.savePages === false ? null : "page"
      else if (hasPara) kind = "paragraph"
      else if (hasLine) kind = "line"
      else if (hasTick && saveTicks) kind = "tick"
      else if (isAsked) kind = "paragraph"

      const savedAt = this.now()
      if (kind !== null && (isAsked || savedAt >= this.savesAgainAt)) {
        checkpoint = this.store.save({
          kind,
          pageNumber: this.currentPageNumber,
          // Without the one that the document asked for after its preamble,
          // the next run would read all of it again.
          costMs: isAsked ? this.preambleMs : elapsedMs,
          assigned: this.assigned,
          consumed: this.delivered,
          metadataBytes:
            512 + this.delivered.size * 72 + this.pendingLines.size * 96,
        })
        if (checkpoint.reason === "budget") {
          // Each attempt copies all that changed since the last one that
          // fitted. Spend at most a twentieth of the run on attempts.
          const now = this.now()
          this.savesAgainAt = now + Math.max(1000, 20 * (now - savedAt))
        }
        if (checkpoint.saved && checkpoint.id !== undefined) {
          this.assigned.clear()
          this.lastCheckpointAt = this.now()
          if (kind === "line") this.store.setFocus(checkpoint.id)
          if (kind === "page") this.ticksSincePage = 0
          else if (kind === "tick") this.ticksSincePage++
          const linesRead =
            kind === "tick" || kind === "line"
              ? new Map([...this.pendingLines].map(([k, v]) => [k, { ...v }]))
              : this.pendingLines
          if (kind !== "tick" && kind !== "line") this.pendingLines = new Map()
          this.linesReadByCheckpoint.set(checkpoint.id, linesRead)

          if (kind === "page") {
            this.timeline = this.timeline.filter((e) => this.store.has(e.id))
            for (const id of this.linesReadByCheckpoint.keys()) {
              if (!this.store.has(id)) {
                this.linesReadByCheckpoint.delete(id)
              }
            }
          }
          if (recordOnTimeline) {
            this.recordTimelineEntry(
              checkpoint.id,
              kind,
              this.currentPageNumber,
              linesRead
            )
          }
        }
      }
    }

    if (pageLines) {
      this.pendingLines = new Map()
      this.lastCheckpointAt = this.now()
      this.ticksSincePage = 0
    }
    return {
      result,
      pageLines,
      pages: this.stepPages,
      paragraphs: this.stepParagraphs,
      record: this.stepRecord,
      checkpoint,
    }
  }

  /**
   * Restores checkpoint `id` cleanly, resetting internal runner counters and
   * pending line buffers.
   */
  restore(id: CheckpointId, options?: RestoreOptions): void {
    const info = this.store.info(id)
    if (!info) throw new Error(`Unknown checkpoint ${id}`)
    const positions = this.store.restore(id, options, () =>
      this.refreshSources()
    )
    this.blocked = false
    // The run that found no room may have been long past the cursor.
    this.savesAgainAt = 0
    this.assigned.clear()
    this.delivered = this.store.consumedAt(id, !!options?.sources)
    for (const [path, line] of positions)
      this.delivered.set(path, Math.max(this.delivered.get(path) ?? 0, line))
    this.started = true
    this.currentPageNumber = info.pageNumber
    // The page that a tick interrupted has read these already.
    const lines =
      (info.kind === "tick" || info.kind === "line") &&
      this.linesReadByCheckpoint.get(id)
    this.pendingLines = new Map(
      lines ? [...lines].map(([path, range]) => [path, { ...range }]) : []
    )
    this.ticksSincePage = 0
    this.lastCheckpointAt = this.now()
  }

  /**
   * Replaces the active timeline with a new ordered sequence of checkpoints
   * (for example, after an early-stop join splices a new prefix onto a kept
   * suffix) and prunes dead branches not on the timeline.
   */
  spliceTimeline(
    prefixIds: readonly CheckpointId[],
    keptSuffixIds: readonly CheckpointId[],
    join?: JoinInput,
    reserve: readonly CheckpointId[] = []
  ): { joinRecord?: JoinRecord; reclaimedBytes: number } {
    const byId = new Map<CheckpointId, TimelineEntry>()
    for (const e of this.timeline) byId.set(e.id, e)

    const rebuildEntry = (id: CheckpointId): TimelineEntry | null => {
      const existing = byId.get(id)
      if (existing) return existing
      const info = this.store.info(id)
      if (!info) return null
      return {
        id,
        kind: info.kind,
        pageNumber: info.pageNumber,
        linesRead: this.linesReadByCheckpoint.get(id) ?? new Map(),
      }
    }

    const nextTimeline: TimelineEntry[] = []
    const seen = new Set<CheckpointId>()
    const root = this.store.root
    if (root !== null && this.store.info(root)?.pageNumber === 0) {
      nextTimeline.push(rebuildEntry(root)!)
      seen.add(root)
    }
    for (const id of [...prefixIds, ...keptSuffixIds]) {
      if (seen.has(id)) continue
      seen.add(id)
      const entry = rebuildEntry(id)
      if (entry) nextTimeline.push(entry)
    }

    let joinRecord: JoinRecord | undefined
    if (join) {
      joinRecord = this.store.recordJoin({
        ...join,
        keptIds: join.keptIds ?? keptSuffixIds,
      })
    }

    this.timeline = nextTimeline
    const keepIds = new Set<CheckpointId>(nextTimeline.map((e) => e.id))
    for (const id of reserve) keepIds.add(id)
    if (this.cursorCheckpointId !== null) keepIds.add(this.cursorCheckpointId)
    const reclaimedBytes = this.store.pruneDead(keepIds)
    for (const id of this.linesReadByCheckpoint.keys()) {
      if (!this.store.has(id)) {
        this.linesReadByCheckpoint.delete(id)
      }
    }
    return { joinRecord, reclaimedBytes }
  }

  hasDelivered(path: string, line: number): boolean {
    return (this.delivered.get(path) ?? 0) >= line
  }

  /**
   * Finds the latest surviving checkpoint on the active timeline strictly
   * before `(path, line)` (i.e. where line `line` has NOT yet been delivered).
   */
  findCheckpointBefore(
    path: string,
    line: number,
    sources: ReadonlyMap<string, SourceVersion> = this.sources,
    pageOnly = false
  ): CheckpointId | null {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const { id, kind } = this.timeline[i]!
      if (
        pageOnly &&
        kind !== "page" &&
        kind !== "base" &&
        id !== this.store.root
      )
        continue
      if (this.store.canMoveSources(id, sources, path, line)) return id
    }
    return null
  }

  /** Whether nothing that a checkpoint has read is different in `sources`. */
  canStartFrom(
    id: CheckpointId,
    sources: ReadonlyMap<string, SourceVersion>
  ): boolean {
    return this.store.canMoveSources(id, sources)
  }

  get root(): CheckpointId | null {
    return this.store.root
  }

  /** Forgets every checkpoint after this one, for a run that goes on there. */
  cutTimeline(id: CheckpointId, reserve?: readonly CheckpointId[]): void {
    const ids = this.timeline.map((entry) => entry.id)
    this.spliceTimeline(
      ids.slice(0, ids.indexOf(id) + 1),
      [],
      undefined,
      reserve
    )
  }

  keepBranch(join: JoinInput) {
    this.store.recordJoin(join)
  }

  /** The checkpoints just before this page stay before all others. */
  setPlace(page: number) {
    this.store.setPlace(page)
  }

  /** Ask for the cursor checkpoint in the ordinary forward run. This keeps
   * the PDF and all other host state in step with the saved TeX state. */
  watchParagraph(path?: string, line = 1) {
    this.lineWatch = null
    if (!path) return
    const target = targetLine(path, line, "paragraph", this.sources)
    if (!target || this.hasDelivered(path, target)) return
    this.lineWatch = (p, n) => {
      if (p !== path || n < target) return false
      this.lineWatch = null
      return true
    }
  }

  /**
   * Moves to `(path, line)` and leaves a pinned cursor checkpoint directly
   * before that line or paragraph, before anyone types.
   */
  prepareCursor(options: PrepareCursorOptions): PrepareCursorResult {
    const tStart = this.now()
    const sources = options.sources ?? new Map(this.sources)
    const mode = options.mode ?? "line"
    const maxSteps = options.maxSteps ?? 400

    // Release any previous cursor pin (temporary cursor deleted right after restoring startId).
    const oldCursor = this.cursorCheckpointId
    const oldCursorWasTemp = this.cursorIsTemporary
    if (oldCursor !== null) {
      this.cursorCheckpointId = null
      this.cursorIsTemporary = false
      this.store.unpin(oldCursor)
      this.store.setFocus(null)
    }

    const targetDelivered = targetLine(
      options.path,
      options.line,
      mode,
      sources
    )
    const searchLine = targetDelivered > 0 ? targetDelivered + 1 : options.line

    const startId = this.findCheckpointBefore(options.path, searchLine, sources)
    if (startId === null) {
      throw new Error("No checkpoint available to prepare cursor")
    }

    const tRestore0 = this.now()
    this.restore(startId, { sources })
    const restoreMs = this.now() - tRestore0

    if (oldCursor !== null && oldCursorWasTemp && oldCursor !== startId) {
      this.store.deleteLeaf(oldCursor)
    }

    // Check if `startId` is ALREADY at the exact target line (0 ms replay!).
    const startOpenLine = this.delivered.get(options.path) ?? 0
    if (targetDelivered === 0 || startOpenLine === targetDelivered) {
      this.store.pin(startId)
      this.store.setFocus(startId)
      this.cursorCheckpointId = startId
      this.cursorIsTemporary = false
      return {
        id: startId,
        restoredFrom: startId,
        exact: true,
        deliveredLine: startOpenLine,
        restoreMs,
        replayMs: 0,
        saveMs: 0,
        totalMs: this.now() - tStart,
      }
    }

    // Replay forward from `startId` until `onLine(path, targetDelivered)` fires.
    const tReplay0 = this.now()
    // At an earlier paragraph boundary, remember the last safe pause
    // before trying the precise line. The next command may consume the
    // entire paragraph. Never replay the page a second time.
    const paragraph =
      mode === "line"
        ? targetLine(options.path, options.line, "paragraph", sources)
        : targetDelivered
    let fallback: { id: number; line: number } | undefined
    const attemptReplay = (
      stopAtLine: number
    ): {
      reached: boolean
      delivered: number
      ended: boolean
    } => {
      let triggered = false
      let lastDelivered = startOpenLine
      this.lineWatch = (p, l) => {
        if (p === options.path) {
          lastDelivered = l
          if (l >= stopAtLine) {
            triggered = true
            return true
          }
        }
        return false
      }
      try {
        for (let step = 0; step < maxSteps; step++) {
          const out = this.step({
            saveCheckpoints: false,
            saveTicks: false,
            recordOnTimeline: false,
          })
          if (out.stale)
            throw new Error("Cursor replay requires an earlier checkpoint")
          if (out.result.reason === "end") {
            return { reached: false, delivered: lastDelivered, ended: true }
          }
          if (triggered) {
            // onLine continues through the outer command, even after
            // requesting the wait. Include any overshoot in this result.
            const actual = lastDelivered
            return { reached: true, delivered: actual, ended: false }
          }
        }
        return { reached: false, delivered: lastDelivered, ended: false }
      } finally {
        this.lineWatch = null
      }
    }

    let prior: ReturnType<typeof attemptReplay> | undefined
    if (paragraph > startOpenLine && paragraph < targetDelivered) {
      prior = attemptReplay(paragraph)
      if (prior.reached && prior.delivered < options.line) {
        const saved = this.store.save({
          kind: "cursor",
          pageNumber: this.currentPageNumber,
          assigned: this.assigned,
          consumed: this.delivered,
          metadataBytes: 512 + this.delivered.size * 72,
        })
        if (saved.saved) fallback = { id: saved.id!, line: prior.delivered }
      }
    }
    let attempt =
      prior && (!prior.reached || prior.delivered >= targetDelivered)
        ? prior
        : attemptReplay(targetDelivered)
    let exact = attempt.reached && attempt.delivered < options.line
    if (!exact && fallback) {
      this.restore(fallback.id, { sources })
      attempt = { reached: true, delivered: fallback.line, ended: false }
      exact = true
    }
    if (!exact) {
      // Did not reach target line (e.g. skipped branch or EOF): restore startId.
      this.restore(startId, { sources })
      attempt = { reached: false, delivered: startOpenLine, ended: false }
      exact = false
    }

    const replayMs = this.now() - tReplay0
    const tSave0 = this.now()

    let finalId = startId
    let isTemp = false
    if (exact && fallback && attempt.delivered === fallback.line) {
      finalId = fallback.id
      isTemp = true
      this.store.pin(finalId)
    } else if (exact) {
      const saved = this.store.save({
        kind: "cursor",
        assigned: this.assigned,
        consumed: this.delivered,
        metadataBytes: 512 + this.delivered.size * 72,
        pageNumber: this.currentPageNumber,
        costMs: replayMs,
        sourcePos: { path: options.path, line: attempt.delivered },
        pin: true,
      })
      if (saved.saved && saved.id !== undefined) {
        finalId = saved.id
        isTemp = true
      } else {
        this.restore(startId, { sources })
        this.store.pin(startId)
        exact = false
      }
    } else {
      this.store.pin(startId)
    }

    if (fallback && fallback.id !== finalId)
      this.store.discardTemporary(fallback.id)
    const saveMs = this.now() - tSave0
    this.cursorCheckpointId = finalId
    this.cursorIsTemporary = isTemp
    this.store.setFocus(finalId)

    return {
      id: finalId,
      restoredFrom: startId,
      exact,
      deliveredLine: exact ? attempt.delivered : startOpenLine,
      restoreMs,
      replayMs,
      saveMs,
      totalMs: this.now() - tStart,
    }
  }

  staleNamesAt(id: CheckpointId): ReadonlyMap<StateKey, StaleEntry> {
    return this.store.staleNamesAt(id)
  }

  checkStaleReads(
    checkpointId: CheckpointId,
    input: StaleReadInput
  ): StaleCheckResult {
    return this.store.checkStaleReads(checkpointId, input)
  }

  hasCheckpoint(id: CheckpointId) {
    return this.store.has(id)
  }

  info(id: CheckpointId): CheckpointInfo | undefined {
    return this.store.info(id)
  }

  stats(): StoreStats {
    return this.store.stats()
  }

  getTimeline(): readonly TimelineEntry[] {
    return this.timeline
  }
}

export function createCheckpointRunner(
  m: LiveModule,
  bindings: EngineBindings,
  sources: Map<string, SourceVersion>,
  options: RunnerOptions
): CheckpointRunner {
  return new CheckpointRunner(m, bindings, sources, options)
}

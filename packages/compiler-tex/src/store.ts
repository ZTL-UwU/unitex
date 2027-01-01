import { FsTracker, type FsSnapshot } from "./fs-tracker.ts"
import { StaleNameTracker, type JoinRecord } from "./stale.ts"
import type {
  CheckpointId,
  CheckpointInfo,
  CheckpointKind,
  EngineBindings,
  HostSavedState,
  JoinInput,
  LiveEngineApi,
  LiveModule,
  RestoreOptions,
  SaveOptions,
  SaveResult,
  SourceLocation,
  SourceVersion,
  StaleCheckResult,
  StaleEntry,
  StaleReadInput,
  StateKey,
  StoreOptions,
  StoreStats,
} from "./types.ts"
import { Images, type Image } from "./images.ts"

interface Snapshot {
  readonly id: number
  parentId: number | null
  readonly kind: CheckpointKind
  readonly pageNumber: number
  readonly sourcePos?: SourceLocation
  costMs: number
  pinned: number
  readonly image: Image
  readonly host: HostSavedState
  readonly files: FsSnapshot
  sources: ReadonlyMap<string, SourceVersion>
  readonly consumed: Map<string, number>
  readonly staleOutputs: Set<string>
  aligned?: ReadonlyMap<string, SourceVersion>
  invalid?: boolean
  hostBytes: number
  readonly payloadBytes: number
}

function estimateHostStateBytes(state: HostSavedState): number {
  let bytes = 128 + state.streams.length * 64 + state.files.generation.size * 48
  for (const w of state.files.writes) {
    bytes += 48 + (w.bytes?.byteLength ?? 0)
  }
  if (state.page.bytes) bytes += state.page.bytes.byteLength
  bytes +=
    state.page.missing.length * 32 +
    state.page.callbacks.length * 48 +
    state.page.links.length * 96 +
    state.page.destinations.length * 64 +
    (state.page.unfollowed?.length ?? 0) * 96 +
    state.page.unsupported.length * 64
  return (
    bytes +
    (state.files.reads?.length ?? 0) * 64 +
    (state.auxLines?.length ?? 0) * 96
  )
}

function cloneHostState(state: HostSavedState): HostSavedState {
  return {
    stack: state.stack,
    auxLines: state.auxLines?.map((line) => ({ ...line })),
    streams: state.streams.map((s) => (s ? { ...s } : null)),
    files: {
      reads: state.files.reads?.slice(),
      generation: new Map(state.files.generation),
      writes: state.files.writes.map((w) =>
        w.bytes ? { ...w, bytes: w.bytes.slice() } : { ...w }
      ),
    },
    page: {
      missing: state.page.missing.slice(),
      callbacks: state.page.callbacks.map((c) => ({ ...c })),
      links: state.page.links.map((l) => ({
        box: { ...l.box },
        to: { ...l.to },
      })),
      destinations: state.page.destinations.map((d) => ({ ...d })),
      unfollowed: state.page.unfollowed?.map(({ box, action }) => ({
        box: { ...box },
        action,
      })),
      unsupported: state.page.unsupported.slice(),
      bytes: state.page.bytes ? state.page.bytes.slice() : undefined,
      tag: state.page.tag,
    },
  }
}

const sizeOf = ({ bytes, starts }: SourceVersion) =>
  bytes.buffer.byteLength + starts.length * 8 + 192

const isNear = (a: number, b: number) => Math.abs(a - b) <= 2

/** Each checkpoint owns a complete map, so removal never rewrites a child image. */
export class CheckpointStore {
  private readonly m: LiveModule
  private readonly api: LiveEngineApi
  private readonly bindings: EngineBindings
  private readonly sources: Map<string, SourceVersion>
  private readonly fs: FsTracker
  private readonly stale = new StaleNameTracker()
  private readonly images: Images
  private readonly budget: number
  private readonly nodes = new Map<number, Snapshot>()
  private readonly versions = new Map<SourceVersion, number>()
  private nextId = 1
  private rootId: number | null = null
  private currentId: number | null = null
  private focus: number | null = null
  /** The pages of the cursor, now and before it went far away. */
  private places: readonly number[] = []
  private failed = false
  private hostBytes = 0
  /** All files that checkpoints refer to. */
  private fileBytes = 0
  private reclaimed = 0
  private thinned = 0
  private evicted = 0

  constructor(
    m: LiveModule,
    api: LiveEngineApi,
    bindings: EngineBindings,
    sources: Map<string, SourceVersion>,
    options: StoreOptions = {}
  ) {
    this.m = m
    this.api = api
    this.bindings = bindings
    this.sources = sources
    this.budget = options.budgetBytes ?? 144 * 1024 * 1024
    this.images = new Images(options)
    this.fs = new FsTracker(m.FS, {
      isSource: (path) =>
        this.sources.has(path) && !this.sources.get(path)?.byteInput,
      shared: Array.from(sources.values(), (file) => file.bytes),
      sources,
      foldersOf: options.foldersOf,
    })
  }

  get root() {
    return this.rootId
  }
  get current() {
    return this.currentId
  }
  get isCorrupted() {
    return this.failed
  }
  has(id: number) {
    return this.nodes.has(id)
  }
  hostStateOf(id: number) {
    return this.nodes.get(id)?.host
  }
  setFocus(id: number | null) {
    this.focus = id
  }
  /** The cursor is on this page. What it has left is no longer the focus. */
  setPlace(page: number) {
    const [last] = this.places
    if (last === undefined || isNear(page, last))
      this.places = [page, ...this.places.slice(1)]
    else {
      this.places = [page, last]
      this.focus = null
    }
  }
  nearFocus(page: number) {
    const place = this.places[0] ?? this.nodes.get(this.focus ?? -1)?.pageNumber
    return place !== undefined && isNear(page, place)
  }
  discardTemporary(id: number) {
    const n = this.nodes.get(id)
    if (
      n &&
      n.kind === "cursor" &&
      !n.pinned &&
      id !== this.currentId &&
      id !== this.rootId
    )
      this.remove(n)
  }
  pin(id: number) {
    const n = this.nodes.get(id)
    if (n) n.pinned++
  }
  unpin(id: number) {
    const n = this.nodes.get(id)
    if (n?.pinned) n.pinned--
  }
  list() {
    return Array.from(this.nodes.keys(), (id) => this.info(id)!)
  }
  info(id: number): CheckpointInfo | undefined {
    const n = this.nodes.get(id)
    if (!n) return
    let depth = 0
    for (let p = n.parentId; p !== null; p = this.nodes.get(p)!.parentId)
      depth++
    return {
      id,
      parentId: n.parentId,
      depth,
      kind: n.kind,
      pageNumber: n.pageNumber,
      costMs: n.costMs,
      sourcePos: n.sourcePos,
      payloadBytes: n.payloadBytes,
      pinned: n.pinned,
    }
  }

  get totalBytes() {
    return (
      this.images.dataBytes +
      this.images.indexBytes +
      this.images.scratchBytes +
      this.fs.retainedBytes +
      this.hostBytes +
      this.sourceBytes +
      this.stale.totalBytes
    )
  }

  /**
   * The present files of the project are in memory without checkpoints too. They
   * still take some of the room, but large images must not take all of it.
   */
  private get sourceBytes() {
    let present = 0
    for (const file of this.sources.values())
      if (this.versions.has(file)) present += sizeOf(file)
    return this.fileBytes - present + Math.min(present, this.budget / 4)
  }

  stats(): StoreStats {
    return {
      totalBytes: this.totalBytes,
      budgetBytes: this.budget,
      diskBytes: this.images.diskBytes,
      liveDiskBytes: this.images.liveDiskBytes,
      imageBytes: this.images.dataBytes,
      recentBytes: this.images.recentBytes,
      indexBytes: this.images.indexBytes,
      fileSnapshotBytes: this.fs.retainedBytes,
      hostStateBytes: this.hostBytes + this.sourceBytes,
      staleMetadataBytes: this.stale.totalBytes,
      scratchBytes: this.images.scratchBytes,
      checkpointCount: this.nodes.size,
      compressedPackets: this.images.compressedCount,
      rawPackets: this.images.rawCount,
      deadReclaimedBytes: this.reclaimed,
      thinnedCount: this.thinned,
      evictedCount: this.evicted,
      currentId: this.currentId,
      rootId: this.rootId,
      corrupted: this.failed,
    }
  }

  private track(sources: ReadonlyMap<string, SourceVersion>, change: 1 | -1) {
    for (const file of sources.values()) {
      const count = (this.versions.get(file) ?? 0) + change
      if (count === 0 || (count === 1 && change === 1))
        this.fileBytes += change * sizeOf(file)
      if (count === 0) this.versions.delete(file)
      else this.versions.set(file, count)
    }
  }

  private remove(n: Snapshot, thin = false) {
    for (const child of this.nodes.values()) {
      if (child.parentId !== n.id) continue
      child.parentId = n.parentId
      child.costMs += n.costMs
    }
    this.nodes.delete(n.id)
    if (n.id === this.focus) this.focus = null
    this.images.release(n.image)
    this.fs.release(n.files)
    this.track(n.sources, -1)
    if (n.aligned) this.track(n.aligned, -1)
    this.hostBytes -= n.hostBytes
    this.stale.deleteCheckpoint(n.id)
    if (thin) this.thinned++
    else this.evicted++
  }

  /**
   * How much a checkpoint matters: 2 for a page just before the cursor, 1 for one
   * before its last place, 0 for all others. An edit goes back to such a page. The
   * waits inside of pages are many, so they don't count.
   */
  private rankOf(kind: CheckpointKind, page: number) {
    if (kind !== "page") return 0
    const at = this.places.findIndex((p) => page <= p && isNear(page, p))
    return at < 0 ? 0 : 2 - at
  }

  /**
   * What a new checkpoint may take the room of. Those on the way to the cursor may
   * take that of any other, or a run that is cancelled again and again would
   * never come there. Waits near it may not, as a slow page has many of them.
   */
  private rightOf({ kind, pageNumber }: SaveOptions) {
    const [place = 0] = this.places
    if (kind === "line") return 2
    if (pageNumber > place) return this.rankOf(kind, pageNumber)
    return kind === "page" || !isNear(pageNumber, place) ? 2 : 1
  }

  /** Makes room by removing checkpoints up to this rank, the lowest first. */
  private trim(most = 2) {
    if (this.totalBytes <= this.budget) return true
    const place =
      this.places[0] ??
      this.nodes.get(this.focus ?? this.currentId ?? -1)?.pageNumber ??
      0
    while (this.totalBytes > this.budget) {
      let victim: Snapshot | undefined
      let best = 0
      let lowest = most
      // Long commands can yield hundreds of waits on a single page.
      // Spread the retained waits before sacrificing an entire page.
      const density = new Map<number, number>()
      for (const n of this.nodes.values())
        if (n.kind === "tick")
          density.set(n.pageNumber, (density.get(n.pageNumber) ?? 0) + 1)
      for (const n of this.nodes.values()) {
        if (
          n.id === this.rootId ||
          n.id === this.currentId ||
          n.pinned ||
          n.id === this.focus
        )
          continue
        const rank = this.rankOf(n.kind, n.pageNumber)
        if (rank > lowest) continue
        const distance = Math.abs(n.pageNumber - place)
        const crowd = n.kind === "tick" ? density.get(n.pageNumber)! : 1
        const score = ((distance + 1) * crowd ** 2) / Math.max(1, n.costMs) ** 2
        if (rank < lowest || score > best) {
          lowest = rank
          best = score
          victim = n
        }
      }
      if (!victim) return false
      this.remove(victim, true)
    }
    return true
  }

  save(options: SaveOptions): SaveResult {
    if (this.failed) return { saved: false, reason: "corrupted" }
    const parent = this.nodes.get(this.currentId ?? -1)
    const flags = this.bindings.marks(this.m)
    const host = this.api.save()
    const sources = new Map(this.sources)
    const files = this.fs.save()
    const consumed = new Map(options.consumed)
    for (const path of host.files.reads ?? [])
      if (!consumed.has(path)) consumed.set(path, Infinity)
    // Only a suspended line stream has an unread tail. Once closed, even
    // an input stopped by endinput depends on the whole logical version.
    const open = new Set(
      host.streams.filter((s) => s?.file).map((s) => s!.path)
    )
    for (const path of consumed.keys())
      if (!open.has(path)) consumed.set(path, Infinity)
    const staleOutputs = new Set(parent?.staleOutputs)
    const hostBytes =
      64 +
      staleOutputs.size * 96 +
      estimateHostStateBytes(host) +
      512 +
      sources.size * 144 +
      (options.metadataBytes ?? 0) +
      files.dirs.size * 128 +
      files.removed.size * 64 +
      Array.from(files.files.values()).reduce(
        (sum, f) => sum + 192 + 8 * f.chunks.length,
        0
      )
    this.track(sources, 1)
    this.hostBytes += hostBytes
    const before = this.images.dataBytes
    const right = this.rightOf(options)
    let image: Image | undefined
    try {
      image = this.images.capture(this.m.HEAPU8, flags, parent?.image, () =>
        this.trim(right)
      )
      if (!this.trim(right)) throw new RangeError("Checkpoint budget")
    } catch (error) {
      if (image) this.images.release(image)
      this.hostBytes -= hostBytes
      this.track(sources, -1)
      this.fs.release(files)
      if (
        error instanceof RangeError ||
        (error instanceof Error && error.name === "QuotaExceededError")
      )
        return { saved: false, reason: "budget" }
      throw error
    }
    const id = this.nextId++
    const payloadBytes = Math.max(0, this.images.dataBytes - before)
    this.nodes.set(id, {
      id,
      parentId: this.currentId,
      kind: parent ? options.kind : "base",
      costMs: options.costMs ?? 0,
      pageNumber: options.pageNumber,
      pinned: options.pin ? 1 : 0,
      sourcePos: options.sourcePos,
      image,
      host,
      files,
      sources,
      consumed,
      staleOutputs,
      hostBytes,
      payloadBytes,
    })
    this.stale.inherit(id, this.currentId, options.assigned)
    this.rootId ??= id
    this.currentId = id
    flags.fill(0)
    return { saved: true, id, bytes: payloadBytes }
  }

  // A kept image still contains the original input stack. The accepted
  // join supplies its logical prefix, including changed line coordinates.
  consumedAt(id: number, logical = true) {
    const n = this.nodes.get(id)!
    const result = new Map(n.consumed)
    if (logical && n.aligned)
      for (const [path, next] of n.aligned) {
        const line = result.get(path)
        if (line !== undefined && Number.isFinite(line))
          result.set(
            path,
            line + next.starts.length - n.sources.get(path)!.starts.length
          )
      }
    return result
  }

  /** Every way back to a checkpoint asks this first. */
  canMoveSources(
    id: number,
    sources: ReadonlyMap<string, SourceVersion>,
    path?: string,
    line = Infinity
  ): boolean {
    const n = this.nodes.get(id)
    if (!n || n.invalid || this.fs.isMixed(sources)) return false
    for (const [name, count] of n.consumed) {
      const original = n.sources.get(name)
      const baseline = (n.aligned ?? n.sources).get(name)
      const delivered =
        count +
        (baseline && original
          ? baseline.starts.length - original.starts.length
          : 0)
      if (name === path && delivered >= line) return false
      const next = sources.get(name)
      if (next === baseline) continue
      if (!baseline || !next || baseline.byteInput !== next.byteInput)
        return false
      const end = Number.isFinite(delivered)
        ? baseline.starts[delivered]
        : baseline.bytes.length
      if (
        end === undefined ||
        end !==
          (Number.isFinite(delivered)
            ? next.starts[delivered]
            : next.bytes.length)
      )
        return false
      for (let i = 0; i < end; i++)
        if (baseline.bytes[i] !== next.bytes[i]) return false
    }
    try {
      this.validateSources(n, sources, true)
      return true
    } catch {
      return false
    }
  }

  private validateSources(
    n: Snapshot,
    sources: ReadonlyMap<string, SourceVersion>,
    logical: boolean
  ) {
    return n.host.streams.map((stream) => {
      if (!stream?.file) return stream
      const next = sources.get(stream.path)
      if (!next || next.byteInput)
        throw new Error("Missing registered source " + stream.path)
      const file = logical
        ? (n.aligned?.get(stream.path) ?? stream.file)
        : stream.file
      const line = stream.line! + file.starts.length - stream.file.starts.length
      this.bindings.move(file, next, line)
      return file === stream.file ? stream : { ...stream, file, line }
    })
  }

  private align(n: Snapshot, sources: ReadonlyMap<string, SourceVersion>) {
    n.invalid = true
    // The buffered line cannot be replaced, even at a certified join.
    for (const stream of n.host.streams) {
      if (!stream?.file) continue
      const previous = n.aligned?.get(stream.path) ?? stream.file
      const next = sources.get(stream.path)
      if (!next) return
      const line =
        stream.line! + previous.starts.length - stream.file.starts.length
      try {
        if (
          this.bindings.move(previous, next, line) !==
          line + next.starts.length - previous.starts.length
        )
          return
      } catch {
        return
      }
    }
    if (n.aligned) this.track(n.aligned, -1)
    n.invalid = false
    n.aligned = sources
    if (n.aligned) this.track(n.aligned, 1)
  }

  restore(id: number, options: RestoreOptions = {}, refresh?: () => void) {
    const n = this.nodes.get(id)
    if (!n) throw new Error("Unknown checkpoint " + id)
    const sources = options.sources ?? n.sources
    const streams = this.validateSources(n, sources, !!options.sources)
    // Only a complete restore can recover a partially applied image.
    const old =
      this.failed || options.full
        ? undefined
        : this.nodes.get(this.currentId ?? -1)
    const recover = this.failed
    const oldFiles: string[] = []
    if (options.sources)
      for (const [path, file] of this.sources)
        if (file.byteInput && sources.get(path) !== file) oldFiles.push(path)
    this.failed = true
    this.currentId = null
    this.images.restore(
      this.m.HEAPU8,
      this.bindings.marks(this.m),
      n.image,
      old?.image
    )
    this.fs.restore(n.files)
    this.fs.syncSources(
      this.sources,
      sources,
      recover,
      options.sources && options.keeps
    )
    refresh?.()
    const positions = new Map<string, number>()
    for (const [index, stream] of streams.entries()) {
      if (!stream?.file) continue
      const delta = stream.line! - n.host.streams[index]!.line!
      if (delta && !this.m._host_move(stream.fd, delta))
        throw new Error("Cannot shift suspended input")
      const line = this.bindings.move(
        stream.file,
        sources.get(stream.path)!,
        stream.line!
      )
      positions.set(
        stream.path,
        Math.max(line, positions.get(stream.path) ?? 0)
      )
    }
    this.api.restore(cloneHostState({ ...n.host, streams }))
    this.currentId = id
    this.failed = false
    if (oldFiles.length > 0) this.forgetUnread(oldFiles, sources)
    return positions
  }

  /**
   * What a checkpoint has not read may as well be the new version, or not be there.
   * Otherwise each would keep the large images of the time when it was made.
   */
  private forgetUnread(
    paths: readonly string[],
    sources: ReadonlyMap<string, SourceVersion>
  ) {
    for (const n of this.nodes.values()) {
      const unread = paths.filter((path) => !n.consumed.has(path))
      const renew = (files: ReadonlyMap<string, SourceVersion>) => {
        const old = unread.filter((path) => {
          const file = files.get(path)
          return file?.byteInput && file !== sources.get(path)
        })
        if (old.length === 0) return files
        const next = new Map(files)
        for (const path of old) {
          const file = sources.get(path)
          if (file?.byteInput) next.set(path, file)
          else next.delete(path)
        }
        this.track(next, 1)
        this.track(files, -1)
        return next
      }
      n.sources = renew(n.sources)
      n.aligned &&= renew(n.aligned)
    }
  }

  recordJoin(input: JoinInput): JoinRecord {
    if (!this.has(input.fromId)) throw new Error("Unknown join source")
    const kept = new Set<number>()
    if (input.keptIds) {
      for (const id of input.keptIds) if (this.has(id)) kept.add(id)
    } else {
      for (const n of this.nodes.values()) {
        if (n.id === input.ontoId || kept.has(n.parentId ?? -1)) kept.add(n.id)
      }
    }
    const prefix = this.nodes.get(input.fromId)!
    for (const id of kept) {
      const n = this.nodes.get(id)!
      this.align(n, prefix.sources)
      // A new prefix may have read a file the physical branch never saw.
      // Keep those dependencies, including failed probes, across later joins.
      const before = n.consumed.size + n.staleOutputs.size
      for (const [path, line] of prefix.consumed)
        if (!n.consumed.has(path) || !Number.isFinite(line))
          n.consumed.set(path, Infinity)
      for (const path of input.changedOutputs ?? []) n.staleOutputs.add(path)
      for (const path of prefix.staleOutputs) n.staleOutputs.add(path)
      const extra = 96 * (n.consumed.size + n.staleOutputs.size - before)
      n.hostBytes += extra
      this.hostBytes += extra
    }
    const record = this.stale.recordJoin(
      input,
      kept,
      (id) => this.nodes.get(id)!.pageNumber
    )
    this.trim()
    return record
  }
  staleNamesAt(id: CheckpointId): ReadonlyMap<StateKey, StaleEntry> {
    return this.stale.staleAt(id)
  }
  hasStaleOutputs(id: CheckpointId) {
    return !!this.nodes.get(id)?.staleOutputs.size
  }
  checkStaleReads(id: CheckpointId, input: StaleReadInput): StaleCheckResult {
    // A later edit can introduce an input of an output file that no
    // original page read. Rebuild its contents from the initial prefix.
    const outputs = this.nodes.get(id)?.staleOutputs
    for (const file of input.reads ?? [])
      if (outputs?.has(file))
        return { ok: false, file, hits: [], safeRestartId: this.rootId! }
    return this.stale.checkReads(id, input, (restart) =>
      this.has(restart) ? restart : this.rootId!
    )
  }
  pruneDead(ids: Iterable<number>) {
    const keep = new Set(ids)
    const before = this.totalBytes
    for (const n of this.nodes.values()) {
      if (
        n.id !== this.rootId &&
        n.id !== this.currentId &&
        !n.pinned &&
        !keep.has(n.id)
      )
        this.remove(n)
    }
    this.images.trimFile()
    const freed = before - this.totalBytes
    this.reclaimed += freed
    return freed
  }
  deleteLeaf(id: number) {
    const n = this.nodes.get(id)
    if (
      !n ||
      n.pinned ||
      id === this.rootId ||
      id === this.currentId ||
      id === this.focus
    )
      return false
    for (const child of this.nodes.values())
      if (child.parentId === id) return false
    const before = this.totalBytes
    this.remove(n)
    this.reclaimed += before - this.totalBytes
    return true
  }
  dispose() {
    for (const n of this.nodes.values()) this.remove(n)
    this.images.clearFile()
    this.fs.dispose()
    this.currentId = null
    this.rootId = null
  }
}

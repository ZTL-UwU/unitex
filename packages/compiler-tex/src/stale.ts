import type {
  CheckpointId,
  JoinInput,
  StaleCheckResult,
  StaleEntry,
  StaleReadInput,
  StateKey,
} from "./types.ts"

const FLAG_READ = 1
const FLAG_ALWAYS = 8

/** Approximate byte size per stale map entry for honest budget accounting. */
const BYTES_PER_ENTRY = 96

export interface JoinRecord {
  readonly id: number
  readonly fromId: CheckpointId
  readonly ontoId: CheckpointId
  readonly restartId: CheckpointId
  readonly restartOrder: number
  readonly stale: ReadonlyMap<StateKey, StaleEntry>
}

/** Each entry describes the immutable value in a particular saved heap.
 * The logical timeline can change repeatedly without changing that heap. */
export class StaleNameTracker {
  private nextJoinId = 1
  /** Effective stale map attached to each kept checkpoint (shared by reference!). */
  private readonly checkpointStale = new Map<
    CheckpointId,
    ReadonlyMap<StateKey, StaleEntry>
  >()
  /** Refcount of unique stale maps for honest byte accounting. */
  private readonly mapRefs = new Map<
    ReadonlyMap<StateKey, StaleEntry>,
    number
  >()
  private metadataBytes = 0

  get totalBytes(): number {
    return this.metadataBytes
  }

  private retainMap(map: ReadonlyMap<StateKey, StaleEntry>): void {
    const prev = this.mapRefs.get(map) ?? 0
    if (prev === 0) {
      let bytes = 64
      for (const entry of map.values()) {
        bytes += BYTES_PER_ENTRY
        if (typeof entry.key === "string") bytes += entry.key.length * 2
      }
      this.metadataBytes += bytes
    }
    this.mapRefs.set(map, prev + 1)
  }

  private releaseMap(map: ReadonlyMap<StateKey, StaleEntry>): void {
    const prev = this.mapRefs.get(map) ?? 0
    if (prev <= 1) {
      if (prev === 1) {
        let bytes = 64
        for (const entry of map.values()) {
          bytes += BYTES_PER_ENTRY
          if (typeof entry.key === "string") bytes += entry.key.length * 2
        }
        this.metadataBytes -= bytes
      }
      this.mapRefs.delete(map)
    } else {
      this.mapRefs.set(map, prev - 1)
    }
  }

  private setMap(
    checkpointId: CheckpointId,
    map: ReadonlyMap<StateKey, StaleEntry>
  ): void {
    const old = this.checkpointStale.get(checkpointId)
    if (old === map) return
    if (old) this.releaseMap(old)
    if (map.size > 0) {
      this.retainMap(map)
      this.checkpointStale.set(checkpointId, map)
    } else {
      this.checkpointStale.delete(checkpointId)
    }
  }

  /**
   * Inherits stale entries from `parentId` when a child checkpoint is created
   * on a branch that resumed from a kept checkpoint.
   */
  inherit(
    childId: CheckpointId,
    parentId: CheckpointId | null,
    assigned?: ReadonlySet<StateKey>
  ): void {
    if (parentId === null) return
    const parentMap = this.checkpointStale.get(parentId)
    if (!parentMap) return
    if (!assigned?.size) return this.setMap(childId, parentMap)
    this.setMap(
      childId,
      new Map([...parentMap].filter(([key]) => !assigned.has(key)))
    )
  }

  /** Drops stale tracking references when a checkpoint is deleted from the store. */
  deleteCheckpoint(checkpointId: CheckpointId): void {
    const old = this.checkpointStale.get(checkpointId)
    if (old) {
      this.releaseMap(old)
      this.checkpointStale.delete(checkpointId)
    }
  }

  /** Returns the effective stale-name map at `checkpointId`. */
  staleAt(checkpointId: CheckpointId): ReadonlyMap<StateKey, StaleEntry> {
    return this.checkpointStale.get(checkpointId) ?? EMPTY_MAP
  }

  recordJoin(
    input: JoinInput,
    keptIds: Iterable<CheckpointId>,
    pageOf: (id: CheckpointId) => number
  ): JoinRecord {
    const joinId = this.nextJoinId++
    const { fromId, ontoId, restartId, restartOrder, differing } = input
    const stale = new Map<StateKey, StaleEntry>()
    for (const change of differing) {
      const { key, flags, before, after } = change
      if (before !== after)
        stale.set(key, {
          key,
          flags,
          held: before,
          restartId,
          restartOrder,
          joinId,
        })
    }
    for (const id of keptIds) {
      const current = this.staleAt(id)
      let next: Map<StateKey, StaleEntry> | undefined
      for (const { key, after, until } of differing) {
        const entry = stale.get(key)
        if (!entry || pageOf(id) >= until) continue
        const old = current.get(key)
        const held = old ? old.held : entry.held
        next ??= new Map(current)
        if (held === after) next.delete(key)
        else
          next.set(key, {
            ...entry,
            held,
            flags: entry.flags | (old?.flags ?? 0),
          })
      }
      if (next) this.setMap(id, next)
    }
    return { id: joinId, fromId, ontoId, restartId, restartOrder, stale }
  }

  /**
   * Checks incoming reads (`flags & 1`), failed lookups (`missing`), and
   * always-compared table/font rows (`flags & 8`) against the stale names at
   * `checkpointId`.
   */
  checkReads(
    checkpointId: CheckpointId,
    input: StaleReadInput,
    resolveRestart: (preferredId: CheckpointId) => CheckpointId
  ): StaleCheckResult {
    const stale = this.checkpointStale.get(checkpointId)
    if (!stale || stale.size === 0) return { ok: true }

    const hitsByKey = new Map<StateKey, StaleEntry>()

    for (const entry of stale.values())
      if (entry.flags & FLAG_ALWAYS) hitsByKey.set(entry.key, entry)
    if (input.rows) {
      for (const row of input.rows) {
        if ((row.flags & (FLAG_READ | FLAG_ALWAYS)) === 0) continue
        const entry = stale.get(row.key)
        if (!entry) continue
        hitsByKey.set(row.key, entry)
      }
    }

    if (input.missing) {
      for (const name of input.missing) {
        const entry = stale.get(name)
        if (entry && !hitsByKey.has(name)) {
          hitsByKey.set(name, entry)
        }
      }
    }

    if (hitsByKey.size === 0) return { ok: true }

    const hits = [...hitsByKey.values()]
    let earliest = hits[0]!
    for (let i = 1; i < hits.length; i++) {
      if (hits[i]!.restartOrder < earliest.restartOrder) {
        earliest = hits[i]!
      }
    }

    return {
      ok: false,
      hits,
      safeRestartId: resolveRestart(earliest.restartId),
    }
  }
}

const EMPTY_MAP: ReadonlyMap<StateKey, StaleEntry> = new Map()

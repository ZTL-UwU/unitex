import {
  inputStackOf,
  sameInput,
  closingKeys,
  rewindReads,
  changedWrites,
  type InputPosition,
} from "./comparison.ts"
export { inputStackOf }
import type {
  CheckpointId,
  DifferingName,
  PageEvent,
  RecordEvent,
  StateKey,
  SourceVersion,
  StepResult,
  WriteEvent,
} from "./types.ts"

export interface IndexedPage {
  readonly number: number
  readonly checkpointId: CheckpointId
  readonly page: PageEvent
  readonly record: RecordEvent
  readonly openStack: readonly InputPosition[]
}

interface KeyHistory {
  always: boolean
  /** Encoded `(page << 2) | (flags & 3)`, sorted by page. */
  uses: number[]
  /** Sorted `(page, digest64)` value assignments (`flags & 4`). */
  changes: { page: number; val: bigint }[]
}

function boundaryKeyOf(record: RecordEvent): string {
  const b = record.boundary
  return b ? JSON.stringify([b.lo, b.hi, record.streams]) : ""
}

function digest64(lo: number, hi: number): bigint {
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)
}

/**
 * Reconstructs auxiliary files from ordered per-page and closing `WriteEvent`s
 * by replaying truncations and sequential appends, in generation order.
 */
export function reconstructAuxiliary(
  pages: readonly { readonly writes: readonly WriteEvent[] }[],
  closingWrites: readonly WriteEvent[]
): Map<string, Uint8Array> {
  const files = new Map<
    string,
    { generation: number; parts: Uint8Array[]; length: number }
  >()
  const apply = (writes: readonly WriteEvent[]) => {
    for (const w of writes) {
      if (w.truncate) {
        files.set(w.path, { generation: w.generation, parts: [], length: 0 })
      } else if (w.bytes) {
        let entry = files.get(w.path)
        if (!entry) {
          entry = { generation: w.generation, parts: [], length: 0 }
          files.set(w.path, entry)
        }
        if (entry.generation !== w.generation) {
          throw new Error(
            `Generation mismatch for ${w.path}: expected ${entry.generation}, got ${w.generation}`
          )
        }
        entry.parts.push(w.bytes)
        entry.length += w.bytes.byteLength
      }
    }
  }
  for (const p of pages) apply(p.writes)
  apply(closingWrites)

  const result = new Map<string, Uint8Array>()
  for (const [path, file] of files) {
    const out = new Uint8Array(file.length)
    let off = 0
    for (const part of file.parts) {
      out.set(part, off)
      off += part.byteLength
    }
    result.set(path, out)
  }
  return result
}

/**
 * Indexes a completed logical timeline (1-based pages `1..N`) so an edit run
 * resuming from any checkpoint `startPage` can check online after each shipped
 * page whether execution has converged with the old suffix.
 *
 * Supply the complete immutable project and the actual terminal result.
 * The caller must pin environment, clock, zone, random seed, packages and
 * format across the comparison, and exclude aliases and external effects.
 * Trust requires auditing all Lua and callbacks, including metadata probes
 * before the first line, and ruling out pdf.includeimage and pdf.includefont.
 * Reuse covers page lists and sequential auxiliary events only. Never feed
 * a provisional splice to TeX or publish a spliced log or PDF. Rebuild for
 * export and whenever final PDF metadata matters.
 */
export interface ReusePolicy {
  readonly auditedLuaAndCallbacks: boolean
  /** Nonstop mode, normal end, reviewed error hooks and retained messages. */
  readonly recoveredErrors?: boolean
}
type Project = ReadonlyMap<string, SourceVersion>
function recorded(page: PageEvent, record: RecordEvent, allowed: number) {
  return (
    !!record.boundary &&
    !!record.rows &&
    !!page.reads &&
    !!record.auxLines &&
    Number.isInteger(record.risks) &&
    !(record.risks & ~allowed) &&
    (!(record.risks & 524288) || Number.isInteger(record.errors)) &&
    !page.unsupported.length
  )
}

export class OnlineStopIndex {
  pages: readonly IndexedPage[]
  readonly closingWrites: readonly WriteEvent[]
  private keys = new Map<StateKey, KeyHistory>()
  readonly tail: StepResult["tail"]
  readonly exit: StepResult
  readonly project: Project
  constructor(
    pages: readonly IndexedPage[],
    closingWrites: readonly WriteEvent[],
    exit: StepResult,
    project: Project
  ) {
    this.pages = pages
    this.closingWrites = closingWrites
    this.exit = exit
    this.project = new Map(project)
    this.tail = exit.tail
    const tail = exit.tail
    this.build()
    const close = (pages.length + 1) * 4 + 1
    for (const key of closingKeys(tail)) this.getOrCreate(key).uses.push(close)
  }

  private getOrCreate(key: StateKey): KeyHistory {
    let h = this.keys.get(key)
    if (!h) {
      h = { always: false, uses: [], changes: [] }
      this.keys.set(key, h)
    }
    return h
  }

  private build(): void {
    for (const p of this.pages) {
      const pageNum = p.number
      if (p.record.rows) {
        for (const r of p.record.rows) {
          const h = this.getOrCreate(r.key)
          if ((r.flags & 8) !== 0) h.always = true
          if ((r.flags & 3) !== 0) {
            h.uses.push(pageNum * 4 + (r.flags & 3))
          }
          if ((r.flags & 4) !== 0) {
            h.changes.push({ page: pageNum, val: digest64(r.lo, r.hi) })
          }
        }
      }
      for (const name of p.page.missing) {
        const h = this.getOrCreate(name)
        // A failed lookup is an incoming read before any assignment.
        h.uses.push(pageNum * 4 + 1)
      }
    }
  }

  /** Value of `key` at the end of 1-based `pageNum` (0 before page 1). */
  valueAt(key: StateKey, pageNum: number): bigint | undefined {
    const h = this.keys.get(key)
    if (!h || h.changes.length === 0 || pageNum <= 0) return undefined
    const arr = h.changes
    let lo = 0
    let hi = arr.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid]!.page <= pageNum) lo = mid + 1
      else hi = mid
    }
    return lo > 0 ? arr[lo - 1]!.val : undefined
  }

  nextAssignment(key: StateKey, page: number) {
    const uses = this.keys.get(key)?.uses
    const next = uses?.find((v) => v >>> 2 > page && (v & 2) !== 0)
    return next === undefined ? Infinity : next >>> 2
  }

  isAlways(key: StateKey): boolean {
    return this.keys.get(key)?.always === true
  }

  /**
   * Returns true if any page strictly after `afterPage` reads `key` before
   * overwriting it (including failed lookups in `page.missing`).
   */
  isLiveAfter(key: StateKey, afterPage: number): boolean {
    const h = this.keys.get(key)
    if (!h || h.uses.length === 0) return false
    const arr = h.uses
    const target = afterPage * 4 + 3
    let lo = 0
    let hi = arr.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid]! <= target) lo = mid + 1
      else hi = mid
    }
    if (lo >= arr.length) return false
    // Check all entries on the first subsequent page where `key` appears:
    // if any of them has incoming read (bit 0), it is live.
    const firstPage = Math.floor(arr[lo]! / 4)
    for (
      let i = lo;
      i < arr.length && Math.floor(arr[i]! / 4) === firstPage;
      i++
    ) {
      if ((arr[i]! & 1) !== 0) return true
    }
    return false
  }

  /**
   * Starts an online comparison session for a run resuming right after
   * `resumedPage` (0 if starting before page 1).
   */
  beginRun(
    resumedPage: number,
    project: Project,
    policy: ReusePolicy
  ): OnlineStopSession {
    return new OnlineStopSession(this, resumedPage, project, policy)
  }

  /** Update only histories touched in the replayed interval. Consumes the old index. Discard outstanding comparison sessions. */
  splice(
    newPrefix: readonly IndexedPage[],
    stopPage: number,
    project: Project
  ): OnlineStopIndex {
    let start = 0
    while (start < stopPage && newPrefix[start] === this.pages[start]) start++
    const changed = new OnlineStopIndex(
      newPrefix.slice(start),
      [],
      { reason: "partial", reasons: [] },
      project
    )
    const touched = new Set(changed.keys.keys())
    for (let i = start; i < stopPage; i++) {
      const p = this.pages[i]!
      for (const row of p.record.rows ?? []) touched.add(row.key)
      for (const name of p.page.missing) touched.add(name)
    }
    function replace<T>(array: T[], update: T[], page: (item: T) => number) {
      let lo = 0
      while (lo < array.length && page(array[lo]!) <= start) lo++
      let hi = lo
      while (hi < array.length && page(array[hi]!) <= stopPage) hi++
      if (lo !== hi || update.length) array.splice(lo, hi - lo, ...update)
    }
    for (const key of touched) {
      const old = this.getOrCreate(key)
      const next = changed.keys.get(key)
      // Keep the conservative classification if a table disappears.
      old.always ||= next?.always ?? false
      replace(old.changes, next?.changes ?? [], (item) => item.page)
      replace(old.uses, next?.uses ?? [], (item) => item >>> 2)
    }
    const merged = new OnlineStopIndex(
      [],
      this.closingWrites,
      this.exit,
      project
    )
    merged.keys = this.keys
    merged.pages = [...newPrefix, ...this.pages.slice(stopPage)]
    return merged
  }
}

export interface StopDecision {
  readonly stop: boolean
  readonly changedOutputs?: readonly string[]
  readonly blocker?: string
  readonly differing: readonly DifferingName[]
}

export class OnlineStopSession {
  private readonly index: OnlineStopIndex
  private readonly resumedPage: number
  private readonly oldVals = new Map<StateKey, bigint>()
  private readonly newVals = new Map<StateKey, bigint>()
  private readonly diff = new Map<StateKey, number>()
  private readonly pendingOld: WriteEvent[] = []
  private readonly pendingNew: WriteEvent[] = []
  private readonly changedOutputs = new Set<string>()
  private readonly changedFiles = new Set<string>()
  private readonly alwaysNew = new Set<StateKey>()

  private readonly allowed: number
  private valid: boolean
  private expected: number
  private oldNumber: number
  constructor(
    index: OnlineStopIndex,
    resumedPage: number,
    project: Project,
    policy: ReusePolicy
  ) {
    this.index = index
    this.resumedPage = resumedPage
    this.expected = resumedPage + 1
    this.oldNumber = resumedPage
    this.allowed =
      (policy.auditedLuaAndCallbacks ? 3 : 0) |
      (policy.recoveredErrors && policy.auditedLuaAndCallbacks ? 524288 : 0)
    const tail = index.tail
    this.valid =
      index.exit.reason === "end" &&
      (index.exit.status === 0 ||
        (index.exit.status === 1 &&
          !!policy.recoveredErrors &&
          (tail?.close?.errors ?? 0) > 0)) &&
      !!tail?.close?.keys &&
      Number.isInteger(tail.close.risks) &&
      !(tail.close.risks & ~this.allowed) &&
      (!(tail.close.risks & 524288) || Number.isInteger(tail.close.errors)) &&
      !!tail.missing &&
      !!tail.reads &&
      !!tail.auxLines &&
      tail.unsupported?.length === 0 &&
      index.pages.every(
        (p, i) =>
          p.number === i + 1 &&
          p.page.number === p.number &&
          recorded(p.page, p.record, this.allowed)
      )
    for (const path of new Set([...project.keys(), ...index.project.keys()])) {
      const a = project.get(path),
        b = index.project.get(path)
      if (
        a !== b &&
        (!a ||
          !b ||
          a.byteInput !== b.byteInput ||
          a.bytes.length !== b.bytes.length ||
          a.bytes.some((byte, i) => byte !== b.bytes[i]))
      )
        this.changedFiles.add(path)
    }
  }

  private getOld(key: StateKey): bigint | undefined {
    const v = this.oldVals.get(key)
    return v !== undefined ? v : this.index.valueAt(key, this.resumedPage)
  }

  private getNew(key: StateKey): bigint | undefined {
    const v = this.newVals.get(key)
    return v !== undefined ? v : this.index.valueAt(key, this.resumedPage)
  }

  private syncDiff(key: StateKey, flags: number): void {
    const o = this.getOld(key)
    const n = this.getNew(key)
    if (o !== n) {
      const prevFlags = this.diff.get(key) ?? 0
      this.diff.set(key, prevFlags | flags)
    } else {
      this.diff.delete(key)
    }
  }

  /**
   * Feeds the newly shipped page `pageNum` into the online comparison and
   * decides whether execution can stop here and keep `old.pages[onto..]`.
   *
   * `eligible`: caller confirms the edited source region has been passed.
   */
  observePage(
    pageNum: number,
    newPage: PageEvent,
    newRecord: RecordEvent,
    stack: readonly InputPosition[],
    eligible: boolean,
    // When the number of pages changes the two streams advance independently.
    onto: number = pageNum
  ): StopDecision {
    if (
      pageNum !== this.expected++ ||
      newPage.number !== pageNum ||
      !recorded(newPage, newRecord, this.allowed)
    )
      this.valid = false
    if (!this.valid)
      return { stop: false, blocker: "incomplete or unsafe run", differing: [] }
    if (onto < this.oldNumber || onto > this.index.pages.length) {
      this.valid = false
      return { stop: false, blocker: "page-out-of-range", differing: [] }
    }
    const oldPage = this.index.pages[onto - 1]
    // Unmatched pages can split the same sequence of writes differently.
    // Compare the whole interval once the streams meet again. This also
    // covers prefix pages replayed from an interrupted run.
    for (const write of newPage.writes) this.pendingNew.push(write)
    while (this.oldNumber < onto) {
      const old = this.index.pages[this.oldNumber++]!
      for (const write of old.page.writes) this.pendingOld.push(write)
      for (const r of old.record.rows ?? []) {
        if ((r.flags & 4) !== 0) {
          this.oldVals.set(r.key, digest64(r.lo, r.hi))
          this.syncDiff(r.key, r.flags)
        }
      }
    }

    // Apply new page rows for this page.
    if (newRecord.rows) {
      for (const r of newRecord.rows) {
        if ((r.flags & 8) !== 0) this.alwaysNew.add(r.key)
        if ((r.flags & 4) !== 0) {
          this.newVals.set(r.key, digest64(r.lo, r.hi))
          this.syncDiff(r.key, r.flags)
        }
      }
    }

    // Must stop strictly before the last page so at least one page is kept.
    if (!eligible || !oldPage) {
      return {
        stop: false,
        blocker: "before-edit",
        differing: [],
      }
    }
    if (onto >= this.index.pages.length) {
      return {
        stop: false,
        blocker: "last-page",
        differing: [],
      }
    }
    if (!sameInput(oldPage.openStack, stack)) {
      return { stop: false, blocker: "input", differing: [] }
    }
    if (boundaryKeyOf(oldPage.record) !== boundaryKeyOf(newRecord)) {
      return {
        stop: false,
        blocker: "boundary",
        differing: [],
      }
    }

    changedWrites(this.pendingOld, this.pendingNew, this.changedOutputs)
    this.pendingOld.length = this.pendingNew.length = 0

    for (const [key, flags] of this.diff) {
      if (
        (flags & 8) !== 0 ||
        this.index.isAlways(key) ||
        this.alwaysNew.has(key) ||
        this.index.isLiveAfter(key, onto)
      ) {
        return {
          stop: false,
          blocker: `key ${String(key)}`,
          differing: [],
        }
      }
    }

    const reject = (blocker: string) => ({
      stop: false,
      blocker,
      differing: [],
    })
    const tail = this.index.tail
    const lineShift = [...this.diff.keys()].some(
      (k) => typeof k === "number" && k >= 0x80030000 && k < 0x80040000
    )
    const reads = new Set<StateKey>()
    const close = new Set<StateKey>(closingKeys(tail))
    const files = new Set(tail?.reads)
    for (const stream of newRecord.streams)
      if (stream.readAt !== undefined) files.add(stream.path)
    for (let i = this.index.pages.length - 1; i >= onto; i--) {
      const p = this.index.pages[i]!
      for (const path of p.page.reads ?? []) files.add(path)
      if (lineShift) {
        rewindReads(reads, p.record, p.page)
        rewindReads(close, p.record)
        // Reuse requires exact files as well as pages. Defer
        // joining until the last line-dependent write has passed.
        for (const write of p.record.auxLines ?? [])
          if (this.diff.has(write.key)) return reject("line write")
      }
    }
    for (const path of this.changedOutputs)
      if (files.has(path)) return reject("readback " + path)
    for (const path of this.changedFiles)
      if (files.has(path)) return reject("readback " + path)
    if (lineShift)
      for (const key of this.diff.keys())
        if (reads.has(key) || close.has(key)) return reject("shift")
    const differing: DifferingName[] = []
    for (const [key, flags] of this.diff) {
      differing.push({
        key,
        flags,
        before: this.getOld(key),
        after: this.getNew(key),
        until: this.index.nextAssignment(key, onto),
      })
    }
    return {
      stop: true,
      changedOutputs: [...this.changedOutputs],
      differing,
    }
  }
}

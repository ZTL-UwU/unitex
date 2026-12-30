import { setImmediate } from "node:timers/promises"

import type { TimedUpdate } from "@unitex/project-model"
import {
  MAX_DOCUMENT_BYTES,
  type Account,
  type CloseReason,
} from "@unitex/server-api"
import * as Y from "yjs"

import { logError, type Database } from "../database.ts"
import {
  appendUpdates,
  compactDocument,
  DocumentConflict,
  DocumentGone,
  loadDocument,
  type DocumentKey,
} from "./documents.ts"
import { Presence } from "./presence.ts"
import { syncMessage } from "./protocol.ts"
import {
  allValuesIn,
  applyWithin,
  decodeUpdate,
  dropIncomplete,
  hasUpdate,
  isUnchanged,
  itemsIn,
  MAX_ITEMS,
  readFirstContent,
  schemaVersionOf,
  TooSlow,
  valuesIn,
} from "./yjs.ts"

/** Merge stored updates when there are this many, so that opening stays fast. */
const MAX_UPDATES = 2000
/** With nobody there, already when there are this many. */
const MAX_UPDATES_AT_REST = 50
/** Or when they are larger than this and than the state before them. */
const MAX_UPDATE_BYTES = 1024 * 1024
/** Or when applying them takes this much longer than twice the state. */
const MAX_UPDATES_MS = 1000
/** How many go into the database at once. */
const MAX_BATCH = 1000
/** How often the list of projects learns that this one changed. */
const TOUCH_MS = 60_000

/** Nobody else is served meanwhile. A large project takes a third of a second. */
const MAX_APPLY_MS = 2000
/** What applying the whole history may take, and so opening the project. */
const MAX_HISTORY_MS = 5000
/** If merging makes it slow, someone may delete what is in the way. */
const MERGE_AGAIN_MS = 60_000
/** Let others have a turn while loading. */
const SLICE_MS = 50

/** One connection to a document. */
export interface Member {
  readonly account: Pick<Account, "id" | "name">
  readonly mayWrite: boolean
  send(message: Uint8Array): void
  close(reason: CloseReason): void
}

/** Whose edits these are, for the history. */
export interface Author {
  readonly account: Pick<Account, "id">
}

/** An edit that the database does not have yet. */
interface QueuedUpdate {
  update: Uint8Array
  from: Author
  /** When it arrived. */
  at: number
}

export type Outcome =
  | "applied"
  /** It builds on edits that are not here. Try again when there are more. */
  | "incomplete"
  /** Not a sound edit. The document is as before. */
  | "refused"
  | "too-large"
  /** The project has no content yet, see `fill`. */
  | "empty"

const bytesOf = (updates: readonly TimedUpdate[]) =>
  updates.reduce((sum, { update }) => sum + update.length, 0)

/**
 * One open document, for as long as someone uses it.
 *
 * Edits are applied in memory at once, and then stored together with all that
 * arrived while the last ones were being stored. Only then are they
 * acknowledged and sent to the others. So whatever someone sees of others is
 * stored, and if storing fails, forgetting this whole object loses nothing
 * that anyone relies on: the clients still have what was not acknowledged.
 *
 * Loading applies the same updates in the same order, so it takes as long as
 * they took when they came. That matters because a different order can take a
 * thousand times longer, see `applyWithin`, and merging changes the order.
 *
 * Loading, storing and merging never overlap, because `work` does one after
 * the other. Merging also stores the edits that it finds in the queue: the
 * merged state contains them, and the history must not lack what that has.
 */
export class Room {
  readonly presence: Presence
  private readonly members = new Set<Member>()
  private users = 0

  /** Null while it loads. */
  private doc: Y.Doc | null = null
  /** Values in the items of `doc`. Some that were deleted may count too. */
  private values = 0
  /** Edits that `doc` has, and that the database does not have yet. */
  private queue: QueuedUpdate[] = []
  /** How many edits ever left the queue. */
  private storedCount = 0

  /** The number of the last stored update. */
  private seq = 0
  /** What is stored: a merged state, if there is one, and all after it. */
  private state: Uint8Array | null = null
  private since: TimedUpdate[] = []
  private historyBytes = 0
  /** How long it takes to apply. */
  private historyMs = 0
  /** Of the state, or else of the first update. */
  private first = { bytes: 0, ms: 0 }
  /** Merging made it slow, so do not try before this time. */
  private mergeAgainAt = 0
  private touchedAt = 0
  /** How many wait for a moment when everything in `doc` is stored. */
  private readers = 0

  private working = false
  private failure: Error | null = null
  private readonly waiting = new Set<{
    isReached: () => boolean
    end: (result: boolean | Error) => void
  }>()

  private readonly db: Database
  private readonly key: DocumentKey
  private readonly onEnd: () => void
  private readonly onMerged: () => void

  constructor(options: {
    db: Database
    key: DocumentKey
    /** The history has become longer. */
    onMerged?: () => void
    /** From here on this object is of no use. */
    onEnd: () => void
  }) {
    this.db = options.db
    this.key = options.key
    this.onEnd = options.onEnd
    this.onMerged = options.onMerged ?? (() => {})
    this.presence = new Presence(this.key.kind, this.members)
  }

  /** Keeps the document in memory until `leave`. */
  enter(member?: Member): void {
    this.users++
    if (member) this.members.add(member)
    void this.work()
  }

  leave(member?: Member): void {
    this.users--
    if (member) {
      this.members.delete(member)
      this.presence.remove(member)
    }
    void this.work()
  }

  /**
   * Waits for something that depends on the document or on what is stored.
   * Resolves with false if it takes too long, and rejects if the room ends.
   */
  until(isReached: () => boolean, timeoutMs?: number): Promise<boolean> {
    if (this.failure) return Promise.reject(this.failure)
    if (isReached()) return Promise.resolve(true)
    return new Promise((resolve, reject) => {
      const waiter = {
        isReached,
        end: (result: boolean | Error) => {
          clearTimeout(timer)
          this.waiting.delete(waiter)
          if (typeof result === "boolean") resolve(result)
          else reject(result)
        },
      }
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => waiter.end(false), timeoutMs)
      this.waiting.add(waiter)
    })
  }

  get isReady(): boolean {
    return this.doc !== null
  }

  async ready(): Promise<void> {
    await this.until(() => this.isReady)
  }

  /** Resolves when everything that was applied so far is in the database. */
  async stored(): Promise<void> {
    const count = this.storedCount + this.queue.length
    await this.until(() => this.storedCount >= count)
  }

  /** Like `stored`, once nobody adds more. Gives up after a while. */
  async settle(timeoutMs: number): Promise<void> {
    await this.until(() => this.isReady && !this.queue.length, timeoutMs)
  }

  /**
   * Shows `use` the document as it is stored, without edits that may still
   * fail. New ones wait meanwhile. It is over at the first `await` in `use`.
   */
  async read<T>(use: (doc: Y.Doc) => T): Promise<T> {
    this.readers++
    try {
      while (!this.doc || this.queue.length) {
        await this.until(() => this.isReady && !this.queue.length)
      }
      return use(this.doc)
    } finally {
      this.readers--
      this.notify()
    }
  }

  /** Whether `apply` may be called now. Otherwise wait for it with `until`. */
  get isOpenForEdits(): boolean {
    return (
      this.isReady && !this.readers && this.unstoredBytes < MAX_DOCUMENT_BYTES
    )
  }

  /** The document with edits that are not stored yet. Tell nobody of those. */
  get current(): Y.Doc {
    if (!this.doc) throw new Error("The document is not loaded")
    return this.doc
  }

  /**
   * Updates that give someone the document who has nothing of it. In this
   * order they are as fast there as here. Only for `read`.
   */
  get updates(): readonly Uint8Array[] {
    const updates = this.since.map(({ update }) => update)
    return this.state ? [this.state, ...updates] : updates
  }

  /** The number of the last stored update. 0 if it has not loaded yet. */
  get storedSeq(): number {
    return this.seq
  }

  /** How long it takes to load the document again. */
  get loadingMs(): number {
    return this.historyMs
  }

  /** The edits that wait for the database, in bytes. */
  private get unstoredBytes(): number {
    return this.queue.reduce((sum, { update }) => sum + update.length, 0)
  }

  /** Applies an edit from outside. It may contain anything. */
  apply(update: Uint8Array, from: Member): Outcome {
    const doc = this.current
    const decoded = decodeUpdate(update)
    if (!decoded) return "refused"
    if (hasUpdate(doc, decoded)) return "applied"
    const version = schemaVersionOf(doc)
    if (!version) return "empty"
    // Deleting always works, as it is how a document gets smaller again.
    if (
      decoded.structs.length &&
      (this.historyMs > MAX_HISTORY_MS || !this.hasRoomFor(update.length))
    ) {
      return "too-large"
    }

    const { length } = this.queue
    const itemsBefore = itemsIn(doc) + this.values
    let problem: "refused" | "too-large" | null = null
    try {
      const start = performance.now()
      applyWithin(MAX_APPLY_MS, doc, update, from)
      this.historyMs += performance.now() - start
      // Otherwise a collaborator could raise the version, and nobody could open
      // the project any more.
      if (!isUnchanged(doc, version)) problem = "refused"
      // Deleting a part of a text makes two of it, so it has a limit too.
      const limit = decoded.structs.length ? MAX_ITEMS : 2 * MAX_ITEMS
      this.values += valuesIn(decoded.structs)
      if (itemsIn(doc) + this.values > limit) this.values = allValuesIn(doc)
      const items = itemsIn(doc) + this.values
      if (items > limit && items > itemsBefore) problem ??= "too-large"
    } catch (error) {
      problem = error instanceof TooSlow ? "too-large" : "refused"
    }
    if (problem) {
      // Yjs cannot take it back, so go back to what is stored, and add what
      // else is in the queue. The others do not notice.
      this.queue.length = length
      this.doc = null
      doc.destroy()
      void this.work()
      return problem
    }
    const isComplete = !dropIncomplete(doc)
    this.notify()
    void this.work()
    return isComplete ? "applied" : "incomplete"
  }

  /** Gives the document its first content, if it has none. */
  fill(
    content: Uint8Array,
    from: Author
  ): "filled" | "already-filled" | "refused" {
    if (schemaVersionOf(this.current)) return "already-filled"
    const first = readFirstContent(MAX_APPLY_MS, content)
    if (!first.ok) return "refused"
    Y.applyUpdate(this.current, first.update, from)
    this.values = allValuesIn(this.current)
    this.notify()
    void this.work()
    return "filled"
  }

  private hasRoomFor(bytes: number): boolean {
    const used = this.historyBytes + this.unstoredBytes
    if (used + bytes <= MAX_DOCUMENT_BYTES) return true
    // That is more than the document really has: text that was typed and
    // deleted again counts twice. So look closer before refusing, unless
    // merging fails and the rest really stays.
    if (this.mergeAgainAt) return false
    const size = Y.encodeStateAsUpdate(this.current).length
    return bytes <= MAX_DOCUMENT_BYTES - size
  }

  private notify(): void {
    for (const waiter of [...this.waiting]) {
      if (waiter.isReached()) waiter.end(true)
    }
  }

  // ---- The database ----

  private async work(): Promise<void> {
    if (this.working || this.failure) return
    this.working = true
    try {
      for (;;) {
        if (!this.doc) await this.load()
        // First, because with several people there is always another edit.
        else if (this.isDue()) await this.merge()
        else if (this.queue.length) await this.store()
        else break
        this.notify()
      }
    } catch (error) {
      this.fail(error as Error)
      return
    }
    this.working = false
    if (!this.users) this.end(new Error("Nobody uses the document any more"))
  }

  private async load(): Promise<void> {
    const { state, updates, seq } = await loadDocument(this.db, this.key)
    if (this.seq !== 0 && seq !== this.seq) throw new DocumentConflict()

    this.state = state
    this.since = updates
    const history = this.updates
    const doc = new Y.Doc()
    this.historyMs = 0
    let turnEnds = performance.now() + SLICE_MS
    const apply = async (update: Uint8Array): Promise<number> => {
      if (performance.now() > turnEnds) {
        await setImmediate()
        turnEnds = performance.now() + SLICE_MS
      }
      const start = performance.now()
      Y.applyUpdate(doc, update)
      const ms = performance.now() - start
      this.historyMs += ms
      return ms
    }
    for (const [i, update] of history.entries()) {
      const ms = await apply(update)
      if (i === 0) this.first = { bytes: update.length, ms }
    }
    for (const { update } of this.queue) await apply(update)

    doc.on("update", (update: Uint8Array, from: Author) => {
      this.queue.push({ update, from, at: Date.now() })
    })
    this.doc = doc
    this.values = allValuesIn(doc)
    this.seq = seq
    this.historyBytes = (state?.length ?? 0) + bytesOf(updates)
    // Then merging has failed before.
    if (this.isSlow()) this.mergeAgainAt = Date.now() + MERGE_AGAIN_MS
  }

  private async store(): Promise<void> {
    // They stay in the queue until they are safe.
    const batch = this.queue.slice(0, MAX_BATCH)
    const updates = this.numbered(batch)
    const touch = this.shouldTouch()
    await appendUpdates(this.db, this.key, this.seq, updates, touch)
    this.since.push(...updates)
    this.historyBytes += bytesOf(updates)
    this.finish(batch, touch)
  }

  /** The numbers that edits from the start of the queue get. */
  private numbered(batch: readonly QueuedUpdate[]): TimedUpdate[] {
    return batch.map(({ update, from, at }, i) => ({
      seq: this.seq + 1 + i,
      at,
      user: from.account.id,
      update,
    }))
  }

  private shouldTouch(): boolean {
    return Date.now() - this.touchedAt >= TOUCH_MS
  }

  /** Takes edits out of the queue that are in the database now. */
  private finish(batch: readonly QueuedUpdate[], touched: boolean): void {
    if (touched) this.touchedAt = Date.now()
    this.seq += batch.length
    this.queue.splice(0, batch.length)
    this.storedCount += batch.length

    for (const { update, from } of batch) {
      const message = syncMessage(this.key.kind, "update", update)
      for (const member of [...this.members]) {
        if (member !== from) member.send(message)
      }
    }
  }

  /** Whether applying the updates takes longer than it should. */
  private isSlow(): boolean {
    return this.historyMs >= 2 * this.first.ms + MAX_UPDATES_MS
  }

  private isDue(): boolean {
    const updates = this.since.length - (this.state ? 0 : 1)
    if (updates < 1 || Date.now() < this.mergeAgainAt) return false
    const { bytes } = this.first
    return (
      updates >= (this.users ? MAX_UPDATES : MAX_UPDATES_AT_REST) ||
      this.historyBytes - bytes >= Math.max(MAX_UPDATE_BYTES, bytes) ||
      this.isSlow()
    )
  }

  /** Replaces all updates with one, unless that is slow to load. */
  private async merge(): Promise<void> {
    // The state has these too, but none that arrive while it is stored.
    const batch = [...this.queue]
    const state = Y.encodeStateAsUpdate(this.current)
    const trial = new Y.Doc()
    const start = performance.now()
    try {
      applyWithin(MAX_APPLY_MS, trial, state)
    } catch (error) {
      if (!(error instanceof TooSlow)) throw error
      this.mergeAgainAt = Date.now() + MERGE_AGAIN_MS
      return
    } finally {
      trial.destroy()
    }
    const ms = performance.now() - start
    const before = this.historyMs
    const touch = batch.length > 0 && this.shouldTouch()
    await compactDocument(this.db, this.key, {
      seq: this.seq,
      state,
      updates: [...this.since, ...this.numbered(batch)],
      touch,
    })
    this.mergeAgainAt = 0
    // Edits may have come meanwhile.
    this.historyMs += ms - before
    this.first = { bytes: state.length, ms }
    this.state = state
    this.since = []
    this.historyBytes = state.length
    this.finish(batch, touch)
    this.onMerged()
  }

  /**
   * Gives up what is in memory. The clients come back with everything that was
   * not acknowledged, and get a new room, which loads what is really stored.
   */
  private fail(error: Error): void {
    let reason: CloseReason = "try-again"
    if (error instanceof DocumentGone) reason = "project-deleted"
    else if (error instanceof DocumentConflict) {
      console.error(
        `Something else wrote to project ${this.key.project}. Run only one server for each database.`
      )
    } else {
      logError(`Cannot load or store project ${this.key.project}`, error)
    }
    this.end(error)
    for (const member of [...this.members]) member.close(reason)
  }

  private end(error: Error): void {
    this.failure = error
    this.onEnd()
    this.presence.end()
    this.doc?.destroy()
    for (const waiter of [...this.waiting]) waiter.end(error)
  }
}

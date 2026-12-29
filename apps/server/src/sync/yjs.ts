import {
  contentHashSchema,
  documentMaps,
  openProject,
  type ContentHash,
  type OpenProblem,
} from "@unitex/project-model"
import * as Y from "yjs"

/** What Yjs does not say about its documents, and what its types leave out. */

type DeleteSet = Y.Snapshot["ds"]
export type DecodedUpdate = ReturnType<typeof Y.decodeUpdate>

/**
 * The most pieces and values a document may have, which is what its memory
 * depends on. Bytes say little about it: 7 MB can hold a million pieces, which
 * take about 400 MB. Writing 1 MB of text with many corrections makes some
 * 130,000.
 */
export const MAX_ITEMS = 500_000
/** The largest value in the project model is a path or a target. */
const MAX_VALUE_BYTES = 64 * 1024
/** The model has none deeper than 2. Very deep ones would fill the stack. */
const MAX_VALUE_DEPTH = 10
/** Room for the clients and deletions of the largest documents. */
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024

/** What Yjs calls the kinds of items that a project has. The model uses no more. */
const itemKinds = { gc: 0, deleted: 1, string: 4, type: 7, any: 8, skip: 10 }
const allowedKinds = new Set(Object.values(itemKinds))
/** And the kinds of shared types: maps and texts. */
const allowedTypes = new Set([1, 2])

/** How many values this is, with all that are in it. */
function countValues(value: unknown, depth = 0): number {
  if (typeof value !== "object" || !value || value instanceof Uint8Array) {
    return 1
  }
  if (depth === MAX_VALUE_DEPTH) throw new Error("Not part of a project")
  return Object.values(value).reduce<number>(
    (sum, inner) => sum + countValues(inner, depth + 1),
    1
  )
}

/** Stops before an update fills the memory. */
class LimitedDecoder extends Y.UpdateDecoderV1 {
  private items = 0
  private deletions = 0

  private count(items: number): void {
    this.items += items
    if (this.items > MAX_ITEMS) throw new Error("Too many items")
  }

  override readClient(): number {
    this.count(1)
    return super.readClient()
  }

  /** The others could hide much in one item, such as whole documents. */
  override readInfo(): number {
    this.count(1)
    const info = super.readInfo()
    if (!allowedKinds.has(info & 31)) throw new Error("Not part of a project")
    return info
  }

  override readTypeRef(): number {
    const type = super.readTypeRef()
    if (!allowedTypes.has(type)) throw new Error("Not part of a project")
    return type
  }

  /** One value. Ends before a large one is in memory. */
  override readAny(): unknown {
    const { arr, pos } = this.restDecoder
    this.restDecoder.arr = arr.subarray(0, pos + MAX_VALUE_BYTES)
    const value: unknown = super.readAny()
    this.restDecoder.arr = arr
    this.count(countValues(value))
    return value
  }

  private countDeletion(): void {
    if (++this.deletions > MAX_ITEMS) throw new Error("Too many deletions")
  }

  /** Yjs calls this for each client, also for one without deletions. */
  override resetDsCurVal(): void {
    this.countDeletion()
    super.resetDsCurVal()
  }

  override readDsClock(): number {
    this.countDeletion()
    return super.readDsClock()
  }
}

/**
 * Yjs always writes them in order. It goes through all pieces in each range, so
 * a few bytes with many large ranges could keep it busy for minutes.
 */
function checkOrder({ clients }: DeleteSet): void {
  for (const ranges of clients.values()) {
    let end = 0
    for (const { clock, len } of ranges) {
      if (clock < end || len < 1) throw new Error("Not made by Yjs")
      end = clock + len
    }
  }
}

/** Null if these bytes are no update, or none that a project can have. */
export function decodeUpdate(update: Uint8Array): DecodedUpdate | null {
  try {
    const decoded = Y.decodeUpdateV2(update, LimitedDecoder)
    checkOrder(decoded.ds)
    return decoded
  } catch {
    return null
  }
}

/** Null if these bytes are no snapshot. */
export function decodeSnapshot(bytes: Uint8Array): Y.Snapshot | null {
  if (bytes.length > MAX_SNAPSHOT_BYTES) return null
  try {
    const snapshot = Y.decodeSnapshot(bytes)
    checkOrder(snapshot.ds)
    return snapshot
  } catch {
    return null
  }
}

export function itemsIn({ store }: Y.Doc): number {
  let items = 0
  for (const structs of store.clients.values()) items += structs.length
  return items
}

/** One item can hold any number of them. This goes through all items. */
export function valuesIn(structs: readonly Y.AbstractStruct[]): number {
  let values = 0
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue
    if (!(struct.content instanceof Y.ContentAny)) continue
    for (const value of struct.content.arr) values += countValues(value)
  }
  return values
}

export const allValuesIn = ({ store }: Y.Doc): number =>
  [...store.clients.values()].reduce((sum, all) => sum + valuesIn(all), 0)

function hasDeletions({ store }: Y.Doc, { clients }: DeleteSet): boolean {
  for (const [client, ranges] of clients) {
    const structs = store.clients.get(client) ?? []
    for (const { clock, len } of ranges) {
      const end = clock + len
      if (end > Y.getState(store, client)) return false
      let i = Y.findIndexSS(structs, clock)
      for (; i < structs.length && structs[i]!.id.clock < end; i++) {
        if (!structs[i]!.deleted) return false
      }
    }
  }
  return true
}

/** Whether applying the update would change nothing. */
export const hasUpdate = (doc: Y.Doc, { structs, ds }: DecodedUpdate) =>
  structs.every(
    ({ id, length }) => id.clock + length <= Y.getState(doc.store, id.client)
  ) && hasDeletions(doc, ds)

/** Whether the document has all edits that a client had at some moment. */
export const hasSnapshot = (doc: Y.Doc, { sv, ds }: Y.Snapshot) =>
  [...sv].every(([client, clock]) => clock <= Y.getState(doc.store, client)) &&
  hasDeletions(doc, ds)

/**
 * Forgets edits that build on ones which are not here. Yjs would keep them
 * until those arrive, without a limit and without telling anyone, so nobody
 * would know that they are not stored. Returns whether there were any.
 */
export function dropIncomplete({ store }: Y.Doc): boolean {
  const had = store.pendingStructs !== null || store.pendingDs !== null
  store.pendingStructs = null
  store.pendingDs = null
  return had
}

/** Where a document keeps its schema version, or null if it has none. */
export interface SchemaVersion {
  item: Y.Item
  /** The one before, or one that lost against it. */
  left: Y.AbstractStruct | null
}

export function schemaVersionOf(doc: Y.Doc): SchemaVersion | null {
  const item = doc.getMap(documentMaps.meta)._map.get("schemaVersion")
  return item && !item.deleted ? { item, left: item.left } : null
}

/**
 * Whether nobody has written the schema version since. Writing the same number
 * counts too, as when someone fills the project a second time. If two people
 * write at once, Yjs keeps one and puts the other to its left.
 */
export function isUnchanged(doc: Y.Doc, before: SchemaVersion): boolean {
  const now = schemaVersionOf(doc)
  return now?.item === before.item && now.left === before.left
}

export class TooSlow extends Error {}

/**
 * Applies an update, and throws `TooSlow` when that takes too long. The document
 * is of no use after any error.
 *
 * Where two clients insert at the same place, Yjs compares each piece of one
 * with all of the other. That is nothing for what people type, but 140 KB made
 * for it would stop this process, and so everyone's work, for half a minute.
 * Yjs has nothing to interrupt it, but it looks into these maps for each piece.
 */
export function applyWithin(
  maxMs: number,
  doc: Y.Doc,
  update: Uint8Array,
  from?: unknown
): void {
  const end = performance.now() + maxMs
  const watch = <K, V>(map: Map<K, V>) => {
    map.get = (key) => {
      if (performance.now() > end) throw new TooSlow("This takes too long")
      return Map.prototype.get.call(map, key) as V | undefined
    }
  }
  const watched: object[] = [doc.store.clients]
  watch(doc.store.clients)
  doc.transact(({ deleteSet }) => {
    watch(deleteSet.clients)
    watched.push(deleteSet.clients)
    Y.applyUpdate(doc, update, from)
  }, from)
  // The one of the class again. Folding reads the deletions later.
  for (const map of watched) Reflect.deleteProperty(map, "get")
}

/** Reads the first content of a project, and says what is wrong with it. */
export function readFirstContent(
  maxMs: number,
  update: Uint8Array
): { ok: true; update: Uint8Array } | { ok: false; problem: OpenProblem } {
  const damaged = { ok: false, problem: { type: "damaged" } } as const
  if (!decodeUpdate(update)) return damaged
  const doc = new Y.Doc()
  try {
    applyWithin(maxMs, doc, update)
  } catch {
    return damaged
  }
  if (dropIncomplete(doc)) return damaged
  const opened = openProject(doc)
  if (!opened.ok) return opened
  // Without whatever else the bytes had in them.
  return { ok: true, update: Y.encodeStateAsUpdate(doc) }
}

/**
 * The binary files that entries refer to, also entries that the project model
 * leaves out because something else in them is wrong. Someone may repair those.
 */
export function hashesIn(doc: Y.Doc): Set<ContentHash> {
  const hashes = new Set<ContentHash>()
  for (const entry of doc.getMap(documentMaps.files).values()) {
    if (!(entry instanceof Y.Map)) continue
    const blob = entry.get("blob") as { hash?: unknown } | undefined
    const { data } = contentHashSchema.safeParse(blob?.hash)
    if (data) hashes.add(data)
  }
  return hashes
}

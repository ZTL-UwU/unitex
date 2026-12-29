import * as Y from "yjs"
import { z } from "zod"

import type { Bytes, ContentHash } from "./bytes.ts"
import { blobReferenceSchema } from "./document.ts"
import { versionIdSchema } from "./ids.ts"
import {
  concat,
  encodeDeleted,
  packUpdate,
  type DeleteSet,
} from "./pack-update.ts"
import { decodeUtf8, encodeUtf8 } from "./utf8.ts"

/**
 * What happened to a project, kept beside its document.
 *
 * The document forgets: Yjs drops deleted text, and compaction drops who wrote
 * what. So storage keeps every update it took as part of a history, with its
 * number, time and author. A moment in a project is the number of the last
 * update before it. See docs/HISTORY_PLAN.md.
 */

/** One stored Yjs update, with what the document itself does not say. */
export interface TimedUpdate {
  /** Its number, as in `StoredDocument.cursor`. */
  seq: number
  /** When it was stored. For edits made offline that is when they arrived. */
  at: number
  /** An account of the server. Null on this computer, or if nobody knows. */
  user: string | null
  update: Uint8Array
}

/**
 * What one author did in a short time, as one Yjs update. The update says what:
 * its structs are what they inserted, and its delete set what they deleted.
 *
 * Parts of several people can cover the same numbers. Together they are a
 * window, and it is whole: the project existed as it was before a window and
 * after it, and in between nobody knows any more. Applying a part may need the
 * other parts of its window.
 */
export interface HistoryPart {
  /** The first number of its window. */
  first: number
  /** The last number of its window, and so the moment after it. */
  seq: number
  /** When its author began and stopped. */
  start: number
  end: number
  user: string | null
  update: Bytes
}

export const namedVersionSchema = z.object({
  id: versionIdSchema,
  /** The moment it names. Always the end of a window. */
  seq: z.int().min(0),
  name: z.string().min(1).max(200),
  /** When it was named. */
  createdAt: z.int(),
  /** Null on this computer, and for people who may not know. */
  createdBy: z.uuid().nullable(),
})
/** A moment that someone gave a name. */
export type NamedVersion = z.infer<typeof namedVersionSchema>

/** How much time one window covers at most, apart from its last update. */
export const WINDOW_MS = 10 * 60_000

/** When a project's history is larger, its oldest half is folded. */
export const MAX_HISTORY_BYTES = 32 * 1024 * 1024
/** How many versions people can name in one project. */
export const MAX_NAMED_VERSIONS = 200

/**
 * Puts updates together to parts, in windows of up to `WINDOW_MS`. A window
 * ends at each moment in `stops`, so that named versions stay exact.
 * `updates` are in the order of their numbers.
 */
export function gatherParts(
  updates: Iterable<TimedUpdate>,
  stops: Iterable<number> = []
): HistoryPart[] {
  const ends = new Set(stops)
  const parts: HistoryPart[] = []
  let window: TimedUpdate[] = []
  const close = () => {
    parts.push(...partsOf(window))
    window = []
  }
  for (const update of updates) {
    // Clocks can also go back.
    const isLate =
      window.length > 0 && Math.abs(update.at - window[0]!.at) >= WINDOW_MS
    if (isLate) close()
    window.push(update)
    if (ends.has(update.seq)) close()
  }
  close()
  return parts
}

function partsOf(window: readonly TimedUpdate[]): HistoryPart[] {
  const byUser = new Map<string | null, TimedUpdate[]>()
  for (const update of window) {
    const own = byUser.get(update.user)
    if (own) own.push(update)
    else byUser.set(update.user, [update])
  }
  return Array.from(byUser, ([user, own]) => {
    const times = own.map(({ at }) => at)
    return {
      first: window[0]!.seq,
      seq: window.at(-1)!.seq,
      start: Math.min(...times),
      end: Math.max(...times),
      user,
      update: new Uint8Array(
        packUpdate(Y.mergeUpdates(own.map(({ update }) => update)))
      ),
    }
  })
}

/**
 * Makes a history coarser: one part without an author for all that happened
 * between two `stops`. What came and went in between is gone, but text that was
 * there at one stop and not at the next one stays. The result ends at the last
 * stop, and stops that are not the end of a window are left out.
 *
 * It is for viewers, who may compare named versions but not see who wrote what
 * and when, and for histories that grow too large. The times are still those of
 * the edits, so take them out for viewers. What remains of dropped text is its
 * length, and the ID of a file that came and went.
 */
export function foldParts(
  parts: readonly HistoryPart[],
  stops: Iterable<number>
): HistoryPart[] {
  const steps = folding(parts, stops)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/**
 * Like `foldParts`, but calls `turn` after each part. Folding a large history
 * can take seconds, and a server has others to serve.
 */
export async function foldPartsInTurns(
  parts: readonly HistoryPart[],
  stops: Iterable<number>,
  turn: () => Promise<void> | void
): Promise<HistoryPart[]> {
  const steps = folding(parts, stops)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    await turn()
  }
}

function* folding(
  parts: readonly HistoryPart[],
  stops: Iterable<number>
): Generator<void, HistoryPart[]> {
  const wanted = new Set(stops)
  const folded: HistoryPart[] = []
  // It forgets what is deleted after each transaction, and so at each stop.
  const doc = new Y.Doc()
  let deleted: DeleteSet[] = []
  doc.on("afterTransaction", ({ deleteSet }) => void deleted.push(deleteSet))
  let vector: Uint8Array | undefined
  let first = parts[0]?.first ?? 0
  let start = Infinity
  let end = -Infinity
  for (const [i, part] of parts.entries()) {
    if (i > 0) yield
    Y.applyUpdate(doc, part.update)
    start = Math.min(start, part.start)
    end = Math.max(end, part.end)
    const next = parts[i + 1]
    if (next?.seq === part.seq || !wanted.has(part.seq)) continue
    const update = changesOf(doc, vector, Y.mergeDeleteSets(deleted))
    folded.push({
      first,
      seq: part.seq,
      start,
      end,
      user: null,
      update,
    })
    vector = Y.encodeStateVector(doc)
    deleted = []
    if (next) first = next.first
    start = Infinity
    end = -Infinity
  }
  doc.destroy()
  return folded
}

/**
 * What a document has beyond `vector`, with `deleted` as its deletions. Yjs
 * would add all deletions there ever were, and so at each stop once more.
 */
function changesOf(
  doc: Y.Doc,
  vector: Uint8Array | undefined,
  deleted: DeleteSet
): Bytes {
  const { store } = doc
  const { pendingStructs, pendingDs } = store
  store.pendingStructs = null
  store.pendingDs = null
  const whole = Y.encodeStateAsUpdate(doc, vector)
  // An update ends with its deletions.
  const end = whole.length - encodeDeleted(Y.snapshot(doc).ds).length
  const update = concat(whole.subarray(0, end), encodeDeleted(deleted))
  store.pendingStructs = pendingStructs
  store.pendingDs = pendingDs
  // What waits for something that is not here yet. It may come after the last
  // stop.
  const waiting = [pendingStructs?.update, pendingDs].filter((part) => !!part)
  if (waiting.length === 0) return update
  return Y.mergeUpdates([
    update,
    ...waiting.map((part) => Y.convertUpdateFormatV2ToV1(part!)),
  ]) as Bytes
}

/** How many bytes the updates of these parts have. */
export const sizeOfParts = (parts: readonly HistoryPart[]): number =>
  parts.reduce((sum, { update }) => sum + update.length, 0)

/**
 * Whether folded parts are worth the detail that is lost: they have to save a
 * quarter of what was not folded yet, which is what came after `completeSince`.
 * Only then may they replace the others. Folding makes ordinary typing larger,
 * because Yjs keeps a piece for each gap that deleted text leaves. What can
 * grow without end is long passages that come and go, and of those little
 * remains.
 */
export function isFoldingWorth(
  /** What was folded now, with the beginning that was folded before. */
  parts: readonly HistoryPart[],
  folded: readonly HistoryPart[],
  completeSince: number
): boolean {
  const loose = parts.filter(({ seq }) => seq > completeSince)
  const saved = sizeOfParts(parts) - sizeOfParts(folded)
  return saved > 0 && saved >= sizeOfParts(loose) / 4
}

/**
 * Whether a history is so large that some of it should be folded. After an
 * attempt that was not worth it, with `triedAt` bytes, it first has to grow by
 * a quarter. Remembering that in memory is enough. Forget it once the history
 * is folded, deleted or starts anew.
 */
export const isTooLarge = (
  bytes: number,
  triedAt = 0,
  limit = MAX_HISTORY_BYTES
): boolean => bytes > limit && bytes >= (5 / 4) * triedAt

/** Every binary file that these updates mention, also those replaced since. */
export function filesInUpdates(
  updates: Iterable<Uint8Array>
): Set<ContentHash> {
  const hashes = new Set<ContentHash>()
  for (const update of updates) {
    for (const struct of Y.decodeUpdate(update).structs) {
      if (!(struct instanceof Y.Item)) continue
      if (!(struct.content instanceof Y.ContentAny)) continue
      for (const value of struct.content.arr) {
        const blob = blobReferenceSchema.safeParse(value)
        if (blob.success) hashes.add(blob.data.hash)
      }
    }
  }
  return hashes
}

const partHeaderSchema = z
  .tuple([
    z.int().min(0), // first
    z.int().min(0), // seq
    z.number(), // start
    z.number(), // end
    z.string().nullable(), // user
    z.int().min(0), // bytes of the update
  ])
  .refine(([first, seq, start, end]) => first <= seq && start <= end)

/**
 * Parts as one piece of data: the length of a header in 4 bytes, the header as
 * JSON, and the updates one after the other.
 */
export function encodeParts(parts: readonly HistoryPart[]): Bytes {
  const header = encodeUtf8(
    JSON.stringify(
      parts.map(
        ({ first, seq, start, end, user, update }) =>
          [first, seq, start, end, user, update.length] satisfies z.infer<
            typeof partHeaderSchema
          >
      )
    )
  )
  const size = parts.reduce((sum, { update }) => sum + update.length, 0)
  const bytes = new Uint8Array(4 + header.length + size)
  new DataView(bytes.buffer).setUint32(0, header.length)
  bytes.set(header, 4)
  let at = 4 + header.length
  for (const { update } of parts) {
    bytes.set(update, at)
    at += update.length
  }
  return bytes
}

/** Throws if `bytes` are not from `encodeParts`. */
export function decodeParts(bytes: Uint8Array): HistoryPart[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 4 + view.getUint32(0)
  const header = z
    .array(partHeaderSchema)
    .parse(JSON.parse(decodeUtf8(bytes.subarray(4, at)) ?? ""))
  const parts = header.map(([first, seq, start, end, user, length]) => {
    const update = new Uint8Array(bytes.subarray(at, at + length))
    at += length
    return { first, seq, start, end, user, update }
  })
  if (at !== bytes.length) throw new Error("The history is cut off")
  return parts
}

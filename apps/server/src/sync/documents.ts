import {
  gatherParts,
  type HistoryPart,
  type ProjectId,
  type TimedUpdate,
} from "@unitex/project-model"
import { and, asc, eq, gt, lte } from "drizzle-orm"

import { isMissingReference, type Database } from "../database.ts"
import {
  document,
  documentPart,
  documentUpdate,
  documentVersion,
  project,
} from "../schema.ts"

export interface DocumentKey {
  project: ProjectId
  kind: (typeof document.$inferSelect)["kind"]
}

export interface StoredDocument {
  /** What was merged. */
  state: Uint8Array | null
  /** What came after that, in the order of the numbers. */
  updates: TimedUpdate[]
  /** The number of the last update, or 0 if there is none. */
  seq: number
}

/** The project was deleted, and its documents with it. */
export class DocumentGone extends Error {
  override readonly name = "DocumentGone"
}

/** Something else wrote to the document. Whoever wants to write is outdated. */
export class DocumentConflict extends Error {
  override readonly name = "DocumentConflict"
}

/** How much goes into the database, or comes out, with one query. */
export const MAX_QUERY_BYTES = 1024 * 1024
export const MAX_QUERY_ROWS = 1000

export const isDocument = ({ project, kind }: DocumentKey) =>
  and(eq(document.projectId, project), eq(document.kind, kind))

const isUpdate = ({ project, kind }: DocumentKey) =>
  and(eq(documentUpdate.projectId, project), eq(documentUpdate.kind, kind))

export const isPart = ({ project, kind }: DocumentKey) =>
  and(eq(documentPart.projectId, project), eq(documentPart.kind, kind))

export const isVersion = ({ project, kind }: DocumentKey) =>
  and(eq(documentVersion.projectId, project), eq(documentVersion.kind, kind))

/** The updates after a number that are not merged yet. */
export async function loadUpdates(
  db: Database,
  key: DocumentKey,
  after = 0
): Promise<TimedUpdate[]> {
  const rows = await db
    .select()
    .from(documentUpdate)
    .where(and(isUpdate(key), gt(documentUpdate.seq, after)))
    .orderBy(asc(documentUpdate.seq))
  return rows.map(({ seq, at, userId, update }) => ({
    seq,
    at: at.getTime(),
    user: userId,
    update,
  }))
}

export const loadDocument = (
  db: Database,
  key: DocumentKey
): Promise<StoredDocument> =>
  db.transaction(
    async (tx) => {
      const [row] = await tx.select().from(document).where(isDocument(key))
      if (!row) return { state: null, updates: [], seq: 0 }
      const { state, seq } = row
      return { state, updates: await loadUpdates(tx, key), seq }
    },
    // Both queries see the same moment, even if someone compacts in between.
    { isolationLevel: "repeatable read", accessMode: "read only" }
  )

/**
 * Whoever writes says which update they saw last. If there is a later one, a
 * second server uses this database, and what this one has in memory is not the
 * whole document. The row also makes writers wait for each other.
 */
async function advance(
  tx: Database,
  key: DocumentKey,
  from: number,
  to: number
) {
  const rows =
    from === 0
      ? await tx
          .insert(document)
          .values({ projectId: key.project, kind: key.kind, seq: to })
          .onConflictDoNothing()
          .returning({ seq: document.seq })
      : await tx
          .update(document)
          .set({ seq: to })
          .where(and(isDocument(key), eq(document.seq, from)))
          .returning({ seq: document.seq })
  if (rows.length) return
  if (await tx.$count(document, isDocument(key))) throw new DocumentConflict()
  throw new DocumentGone()
}

/**
 * Notes in the project's list entry that it changed. Always first: like this, a
 * transaction has the project and then its document, as when deleting it. The
 * other way round, the two could wait for each other.
 */
const touchProject = (tx: Database, { project: id }: DocumentKey) =>
  tx.update(project).set({ updatedAt: new Date() }).where(eq(project.id, id))

/**
 * Adds updates, which are numbered from `seq` + 1. Once this resolves, they are
 * safe.
 */
export async function appendUpdates(
  db: Database,
  key: DocumentKey,
  seq: number,
  updates: readonly TimedUpdate[],
  /** Whether the project's list entry should say that it changed now. */
  touch: boolean
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      if (touch) await touchProject(tx, key)
      await advance(tx, key, seq, seq + updates.length)
      await tx.insert(documentUpdate).values(
        updates.map(({ seq, at, user, update }) => ({
          projectId: key.project,
          kind: key.kind,
          seq,
          at: new Date(at),
          userId: user,
          update,
        }))
      )
    })
  } catch (error) {
    throw isMissingReference(error) ? new DocumentGone() : error
  }
}

/**
 * Where windows have to end: at named versions, and where the history begins to
 * be complete, or known and unknown authors would share a window.
 */
export async function stopsOf(
  tx: Database,
  key: DocumentKey
): Promise<number[]> {
  const versions = await tx
    .select({ seq: documentVersion.seq })
    .from(documentVersion)
    .where(isVersion(key))
  const [row] = await tx
    .select({ seq: document.completeSince })
    .from(document)
    .where(isDocument(key))
  return [...versions, ...(row ? [row] : [])].map(({ seq }) => seq)
}

/**
 * Replaces everything with `state`. The updates after the last state become
 * part of the history, and so do those that `state` contains and that were not
 * stored yet. Without them, later edits could not be shown.
 */
export const compactDocument = (
  db: Database,
  key: DocumentKey,
  {
    seq,
    state,
    updates,
    touch,
  }: {
    /** The number of the last stored update. */
    seq: number
    state: Uint8Array
    /** All after the last state, numbered on beyond `seq` if they are new. */
    updates: readonly TimedUpdate[]
    /** As for `appendUpdates`. */
    touch: boolean
  }
): Promise<void> =>
  db.transaction(async (tx) => {
    if (touch) await touchProject(tx, key)
    // From here on nobody can name a moment, see `nameVersion`.
    await advance(tx, key, seq, updates.at(-1)?.seq ?? seq)
    const parts = gatherParts(updates, await stopsOf(tx, key))
    await insertParts(tx, key, parts)
    await tx.update(document).set({ state }).where(isDocument(key))
    await tx
      .delete(documentUpdate)
      .where(and(isUpdate(key), lte(documentUpdate.seq, seq)))
  })

/** Splits rows so that one query never has too many or too much. */
export function* inBatches<T>(
  rows: readonly T[],
  bytesOf: (row: T) => number
): Generator<T[]> {
  let batch: T[] = []
  let bytes = 0
  for (const row of rows) {
    const isFull =
      batch.length === MAX_QUERY_ROWS || bytes + bytesOf(row) > MAX_QUERY_BYTES
    if (batch.length && isFull) {
      yield batch
      batch = []
      bytes = 0
    }
    batch.push(row)
    bytes += bytesOf(row)
  }
  if (batch.length) yield batch
}

/** Adds parts in the order of the history. */
export async function insertParts(
  tx: Database,
  key: DocumentKey,
  parts: readonly HistoryPart[]
): Promise<void> {
  const rows = parts.map(({ first, seq, start, end, user, update }, i) => ({
    projectId: key.project,
    kind: key.kind,
    seq,
    // Unique in its window, and in order. Nobody needs them to begin at 0.
    index: i,
    first,
    startAt: new Date(start),
    endAt: new Date(end),
    userId: user,
    update,
  }))
  for (const batch of inBatches(rows, ({ update }) => update.length)) {
    await tx.insert(documentPart).values(batch)
  }
}

/** Only `fill` starts a document, so this needs no loading. */
export const hasContent = async (db: Database, key: DocumentKey) =>
  (await db.$count(document, isDocument(key))) > 0

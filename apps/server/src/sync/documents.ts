import type { ProjectId } from "@unitex/project-model"
import { and, eq, lte } from "drizzle-orm"

import { isMissingReference, type Database } from "../database.ts"
import { document, documentUpdate, project } from "../schema.ts"

export interface DocumentKey {
  project: ProjectId
  kind: (typeof document.$inferSelect)["kind"]
}

export interface StoredDocument {
  /** Yjs updates that make up the document, in the order they came. */
  history: Uint8Array[]
  /** The number of the last one, or 0 if there is none. */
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

const isDocument = ({ project, kind }: DocumentKey) =>
  and(eq(document.projectId, project), eq(document.kind, kind))

const isUpdate = ({ project, kind }: DocumentKey) =>
  and(eq(documentUpdate.projectId, project), eq(documentUpdate.kind, kind))

export const loadDocument = (
  db: Database,
  key: DocumentKey
): Promise<StoredDocument> =>
  db.transaction(
    async (tx) => {
      const [row] = await tx.select().from(document).where(isDocument(key))
      if (!row) return { history: [], seq: 0 }
      const rows = await tx
        .select({ update: documentUpdate.update })
        .from(documentUpdate)
        .where(isUpdate(key))
        .orderBy(documentUpdate.seq)
      const updates = rows.map(({ update }) => update)
      return {
        history: row.state ? [row.state, ...updates] : updates,
        seq: row.seq,
      }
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

/** Adds updates after number `seq`. Once this resolves, they are safe. */
export async function appendUpdates(
  db: Database,
  key: DocumentKey,
  seq: number,
  updates: readonly Uint8Array[],
  /** Whether the project's list entry should say that it changed now. */
  touch: boolean
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      // First the project and then its document, as when deleting it. The other
      // way round, the two could wait for each other.
      if (touch) {
        await tx
          .update(project)
          .set({ updatedAt: new Date() })
          .where(eq(project.id, key.project))
      }
      await advance(tx, key, seq, seq + updates.length)
      await tx.insert(documentUpdate).values(
        updates.map((update, i) => ({
          projectId: key.project,
          kind: key.kind,
          seq: seq + 1 + i,
          update,
        }))
      )
    })
  } catch (error) {
    throw isMissingReference(error) ? new DocumentGone() : error
  }
}

/** Replaces everything up to number `seq` with `state`, which contains it. */
export const compactDocument = (
  db: Database,
  key: DocumentKey,
  seq: number,
  state: Uint8Array
): Promise<void> =>
  db.transaction(async (tx) => {
    await advance(tx, key, seq, seq)
    await tx.update(document).set({ state }).where(isDocument(key))
    await tx
      .delete(documentUpdate)
      .where(and(isUpdate(key), lte(documentUpdate.seq, seq)))
  })

/** Only `fill` starts a document, so this needs no loading. */
export const hasContent = async (db: Database, key: DocumentKey) =>
  (await db.$count(document, isDocument(key))) > 0

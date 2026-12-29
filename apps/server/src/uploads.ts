import { and, eq, lt, notExists } from "drizzle-orm"

import type { Database } from "./database.ts"
import { document, project } from "./schema.ts"

/**
 * Projects that arrive in parts: files first, and the text last. One without
 * text is not finished, and `listProjects` leaves it out.
 */

const documentOf = (db: Database) =>
  db
    .select({ id: document.projectId })
    .from(document)
    .where(eq(document.projectId, project.id))

export const isUnfinished = (db: Database) =>
  and(eq(project.isUpload, true), notExists(documentOf(db)))

/** Deletes uploads that broke off. Returns how many there were. */
export async function deleteUnfinished(
  db: Database,
  startedBefore: number
): Promise<number> {
  const isOld = and(
    lt(project.createdAt, new Date(startedBefore)),
    isUnfinished(db)
  )
  const found = await db.select({ id: project.id }).from(project).where(isOld)
  let count = 0
  for (const { id } of found) {
    await db.transaction(async (tx) => {
      // The text may arrive at this moment. Storing it holds the same row, so
      // whoever is second sees what the first did.
      await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, id))
        .for("update")
      const gone = await tx
        .delete(project)
        .where(and(eq(project.id, id), isUnfinished(tx)))
        .returning({ id: project.id })
      count += gone.length
    })
  }
  return count
}

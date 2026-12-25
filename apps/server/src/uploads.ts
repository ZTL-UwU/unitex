import type { ProjectId, VersionId } from "@unitex/project-model"
import { RequestError, noProject } from "./http.ts"
import type { UploadedVersion } from "@unitex/server-api"
import { and, desc, eq, lt, notExists } from "drizzle-orm"

import { isMissingReference, type Database } from "./database.ts"
import { document, project, projectVersion } from "./schema.ts"

/**
 * Projects that arrive in parts: files, then versions, and the text last. One
 * without text is not finished, and `listProjects` leaves it out.
 */

/**
 * For any project that people wrote, and an end for a client that never stops.
 */
export const MAX_VERSIONS = 10_000

const documentOf = (db: Database) =>
  db
    .select({ id: document.projectId })
    .from(document)
    .where(eq(document.projectId, project.id))

export const isUnfinished = (db: Database) =>
  and(eq(project.isUpload, true), notExists(documentOf(db)))

export async function listVersions(
  db: Database,
  projectId: ProjectId
): Promise<UploadedVersion[]> {
  const rows = await db
    .select()
    .from(projectVersion)
    .where(eq(projectVersion.projectId, projectId))
    .orderBy(desc(projectVersion.createdAt), projectVersion.id)
  return rows.map(({ id, name, createdAt, state }) => ({
    id: id as VersionId,
    name,
    createdAt: createdAt.getTime(),
    state: state as UploadedVersion["state"],
  }))
}

export async function addVersion(
  db: Database,
  projectId: ProjectId,
  { id, name, createdAt, state }: UploadedVersion
): Promise<void> {
  const row = { name, createdAt: new Date(createdAt), state }
  try {
    await db.transaction(async (tx) => {
      // Filling the project waits for this, or this sees the text.
      const [found] = await tx
        .select({ id: project.id })
        .from(project)
        .where(eq(project.id, projectId))
        .for("update")
      if (!found) throw noProject()
      if (await tx.$count(document, eq(document.projectId, projectId))) {
        throw new RequestError(
          "already-filled",
          "Versions can only be added before the text"
        )
      }
      const isOfProject = eq(projectVersion.projectId, projectId)
      if ((await tx.$count(projectVersion, isOfProject)) >= MAX_VERSIONS) {
        throw new RequestError("too-large", `Over ${MAX_VERSIONS} versions`)
      }
      await tx
        .insert(projectVersion)
        .values({ projectId, id, ...row })
        .onConflictDoUpdate({
          target: [projectVersion.projectId, projectVersion.id],
          set: row,
        })
    })
  } catch (error) {
    if (!isMissingReference(error)) throw error
    throw new RequestError("invalid-request", "Upload the version's file first")
  }
}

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

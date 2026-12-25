import type { ProjectList, ProjectRecord } from "@unitex/project-model"
import { eq } from "drizzle-orm"

import type { Database } from "./database.ts"
import { project } from "./schema.ts"

export const toProjectRecord = ({
  id,
  name,
  createdAt,
  updatedAt,
}: typeof project.$inferSelect) =>
  ({
    id,
    name,
    createdAt: createdAt.getTime(),
    updatedAt: updatedAt.getTime(),
  }) as ProjectRecord

/**
 * All projects of the server, for code that has already checked permissions.
 * Deleting one also deletes its members, invitations and records of files.
 */
export function createProjectList(db: Database): ProjectList {
  return {
    async list() {
      return (await db.select().from(project)).map(toProjectRecord)
    },
    async get(id) {
      const [row] = await db.select().from(project).where(eq(project.id, id))
      return row ? toProjectRecord(row) : null
    },
    async put({ id, name, createdAt, updatedAt }) {
      const row = {
        name,
        createdAt: new Date(createdAt),
        updatedAt: new Date(updatedAt),
      }
      await db
        .insert(project)
        .values({ id, ...row })
        .onConflictDoUpdate({ target: project.id, set: row })
    },
    async delete(id) {
      await db.delete(project).where(eq(project.id, id))
    },
  }
}

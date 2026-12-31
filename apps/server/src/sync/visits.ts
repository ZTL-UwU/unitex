import type { ProjectId } from "@unitex/project-model"
import type { ProjectHistory } from "@unitex/server-api"
import { and, eq, isNotNull, sql } from "drizzle-orm"

import { logError, type Database } from "../database.ts"
import { document, projectMember } from "../schema.ts"

/** Someone who comes back sooner is still on the same visit. */
export const SAME_VISIT_MS = 30 * 60_000

/** The columns of `project_member` needed to compute `lastVisit`. */
export type VisitColumns = Pick<
  typeof projectMember.$inferSelect,
  "leftAt" | "leftSeq" | "lastVisitAt" | "lastVisitSeq"
>

export function lastVisitFrom(row: VisitColumns): ProjectHistory["lastVisit"] {
  const { leftAt, leftSeq, lastVisitAt, lastVisitSeq } = row
  const isOver = leftAt && leftAt.getTime() < Date.now() - SAME_VISIT_MS
  const at = isOver ? leftAt : lastVisitAt
  const seq = isOver ? leftSeq : lastVisitSeq
  return at && seq !== null ? { seq, at: at.getTime() } : null
}

/**
 * When people last had a project open, so that they can see what happened since.
 *
 * A visit lasts from the first connection of an account to a project until the
 * last one closes. The row says when that was, and while someone is there, it
 * says nothing. If the server ends without noting it, the visit before counts,
 * and people see more changes than they have to.
 */
export function createVisits(db: Database) {
  const writing = new Map<string, Promise<unknown>>()

  /** One after the other for each person in a project. Never rejects. */
  function write(
    project: ProjectId,
    account: string,
    change: () => Promise<unknown>
  ): void {
    const id = `${project} ${account}`
    const done = (writing.get(id) ?? Promise.resolve())
      .then(change)
      .catch((error: unknown) => logError("Cannot note a visit", error))
      .finally(() => {
        if (writing.get(id) === done) writing.delete(id)
      })
    writing.set(id, done)
  }

  const isMember = (project: ProjectId, account: string) =>
    and(eq(projectMember.projectId, project), eq(projectMember.userId, account))

  return {
    begin(project: ProjectId, account: string): void {
      const startedAt = Date.now()
      write(project, account, () => {
        const isNew = sql`${projectMember.leftAt} < ${new Date(startedAt - SAME_VISIT_MS).toISOString()}::timestamptz`
        const { leftAt, leftSeq, lastVisitAt, lastVisitSeq } = projectMember
        return db
          .update(projectMember)
          .set({
            lastVisitAt: sql`case when ${isNew} then ${leftAt} else ${lastVisitAt} end`,
            lastVisitSeq: sql`case when ${isNew} then ${leftSeq} else ${lastVisitSeq} end`,
            leftAt: null,
            leftSeq: null,
          })
          .where(and(isMember(project, account), isNotNull(leftAt)))
      })
    },

    /**
     * `storedSeq` answers with the last thing that the person can have seen, or
     * 0 if that is not known.
     */
    end(
      project: ProjectId,
      account: string,
      storedSeq: () => Promise<number>
    ): void {
      const leftAt = new Date()
      write(project, account, async () => {
        const latest = db
          .select({ seq: document.seq })
          .from(document)
          .where(
            and(eq(document.projectId, project), eq(document.kind, "source"))
          )
        await db
          .update(projectMember)
          .set({
            leftAt,
            leftSeq: (await storedSeq()) || sql`coalesce((${latest}), 0)`,
          })
          .where(isMember(project, account))
      })
    },

    /** The end of the visit before this one, whether or not it has begun. */
    async last(
      project: ProjectId,
      account: string,
      known?: VisitColumns
    ): Promise<ProjectHistory["lastVisit"]> {
      const pending = writing.get(`${project} ${account}`)
      if (!pending && known) return lastVisitFrom(known)
      await pending
      const [row] = await db
        .select()
        .from(projectMember)
        .where(isMember(project, account))
      return row ? lastVisitFrom(row) : null
    },

    async settled(): Promise<void> {
      await Promise.all(writing.values())
    },
  }
}

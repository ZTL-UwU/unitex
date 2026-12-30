import type { ProjectId } from "@unitex/project-model"
import { can } from "@unitex/server-api"

import type { Handlers } from "./api.ts"
import type { Database } from "./database.ts"
import {
  deleteVersion,
  describeHistory,
  renameVersion,
} from "./sync/history.ts"
import type { Sync } from "./sync/sync.ts"

const sourceOf = (project: ProjectId) => ({ project, kind: "source" }) as const

/**
 * What happened to a project. Whoever may not edit it gets to know only what
 * the named versions and the present contain, not who wrote it and when.
 */
export function createHistoryRoutes(db: Database, sync: Sync) {
  return {
    getHistory: async ({ params: { project }, account, role }) =>
      describeHistory(
        db,
        sourceOf(project),
        can(role, "edit")
          ? {
              account: account.id,
              lastVisit: await sync.lastVisit(project, account.id),
            }
          : null
      ),

    async getHistoryParts({ params: { project, after }, account, role }) {
      const { body, bytes } = await sync.historyParts(
        project,
        account.id,
        can(role, "edit") ? after : null
      )
      return new Response(body, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(bytes),
          "content-disposition": "attachment",
        },
      })
    },

    nameVersion: ({ params: { project, version }, account, body }) =>
      sync.nameVersion(project, account.id, { id: version, ...body }),
    renameVersion: ({ params: { project, version }, body }) =>
      renameVersion(db, sourceOf(project), version, body.name),
    deleteVersion: ({ params: { project, version } }) =>
      deleteVersion(db, sourceOf(project), version),
  } satisfies Partial<Handlers>
}

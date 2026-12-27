import { MAX_DOCUMENT_BYTES } from "@unitex/server-api"

import type { Guard, Handlers } from "./api.ts"
import type { Database } from "./database.ts"
import { createUploadLimit } from "./files.ts"
import { noProject } from "./http.ts"
import { createProjectList } from "./project-list.ts"
import {
  acceptInvitation,
  changeRole,
  createInvitation,
  createProject,
  createServerInvitation,
  deleteProject,
  leaveProject,
  listInvitations,
  listMembers,
  listProjects,
  listServerInvitations,
  removeMember,
  renameProject,
  revokeInvitation,
  revokeServerInvitation,
  viewInvitation,
} from "./projects.ts"
import type { Sync } from "./sync/sync.ts"
import { addVersion, listVersions } from "./uploads.ts"

export function createProjectRoutes(
  db: Database,
  sync: Sync,
  accountOf: Guard["accountOf"]
) {
  const startUpload = createUploadLimit()

  return {
    listProjects: ({ account }) => listProjects(db, account.id),
    createProject: ({ account, body }) => createProject(db, account.id, body),
    async getProject({ params: { project }, role }) {
      const record = await createProjectList(db).get(project)
      if (!record) throw noProject()
      return { ...record, role }
    },
    async renameProject({ params: { project }, body }) {
      const isNew = await renameProject(db, project, body.name)
      if (isNew) sync.projectChanged(project)
    },
    deleteProject: ({ params: { project }, account }) =>
      deleteProject(db, project, account.id),
    async fillProject({ params: { project }, account, readBytes }) {
      const endUpload = startUpload(account.id)
      try {
        await sync.fill(project, account.id, () =>
          readBytes(MAX_DOCUMENT_BYTES)
        )
      } finally {
        endUpload()
      }
    },

    listVersions: ({ params: { project } }) => listVersions(db, project),
    addVersion: ({ params: { project, version: id }, body }) =>
      addVersion(db, project, { ...body, id }),

    listMembers: ({ params: { project }, account, role }) =>
      listMembers(db, project, { id: account.id, role }),
    changeRole: ({ params: { project, user }, account, body }) =>
      changeRole(db, project, account.id, user, body.role),
    removeMember: ({ params: { project, user }, account }) =>
      removeMember(db, project, account.id, user),
    leaveProject: ({ params: { project }, account }) =>
      leaveProject(db, project, account.id),

    listInvitations: ({ params: { project } }) => listInvitations(db, project),
    createInvitation: ({ params: { project }, account, body }) =>
      createInvitation(db, project, account.id, body),
    revokeInvitation: ({ params: { project, invitation }, account }) =>
      revokeInvitation(db, project, account.id, invitation),
    listServerInvitations: () => listServerInvitations(db),
    createServerInvitation: ({ account, body }) =>
      createServerInvitation(db, account.id, body.days),
    revokeServerInvitation: ({ params: { invitation } }) =>
      revokeServerInvitation(db, invitation),
    viewInvitation: async ({ body, request }) =>
      viewInvitation(db, body.token, (await accountOf(request.headers))?.id),
    acceptInvitation: ({ account, body }) =>
      acceptInvitation(db, account.id, body.token),
  } satisfies Partial<Handlers>
}

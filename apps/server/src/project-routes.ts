import type { Handlers } from "./api.ts"
import type { Database } from "./database.ts"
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

export const createProjectRoutes = (db: Database) =>
  ({
    listProjects: ({ account }) => listProjects(db, account.id),
    createProject: ({ account, body }) =>
      createProject(db, account.id, body.name),
    async getProject({ params: { project }, role }) {
      const record = await createProjectList(db).get(project)
      if (!record) throw noProject()
      return { ...record, role }
    },
    renameProject: ({ params: { project }, body }) =>
      renameProject(db, project, body.name),
    deleteProject: ({ params: { project }, account }) =>
      deleteProject(db, project, account.id),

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
    viewInvitation: ({ body }) => viewInvitation(db, body.token),
    acceptInvitation: ({ account, body }) =>
      acceptInvitation(db, account.id, body.token),
  }) satisfies Partial<Handlers>

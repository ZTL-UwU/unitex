import { createHash, randomBytes, randomUUID } from "node:crypto"

import type { ProjectId } from "@unitex/project-model"
import {
  can,
  type Action,
  type Invitation,
  type Member,
  type Project,
  type Role,
} from "@unitex/server-api"
import { and, eq, gt, isNull, lte, ne, not, or } from "drizzle-orm"

import type { Database } from "./database.ts"
import { noProject, RequestError } from "./http.ts"
import { createProjectList, toProjectRecord } from "./project-list.ts"
import { invitation, project, projectMember, user } from "./schema.ts"
import { isUnfinished } from "./uploads.ts"
import type { VisitColumns } from "./sync/visits.ts"

export interface Membership {
  role: Role
  visit: VisitColumns
}

const isMembership = (projectId: ProjectId, userId: string) =>
  and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId))

/** What someone is in a project, or null if they are not a member. */
export async function roleIn(
  db: Database,
  projectId: ProjectId,
  userId: string
): Promise<Role | null> {
  const [row] = await db
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(isMembership(projectId, userId))
  return row?.role ?? null
}

/**
 * Like `requireAccess`, and also returns the member's visit columns from the
 * same row so callers do not need a second look-up of `project_member`.
 */
export async function requireMembership(
  db: Database,
  projectId: ProjectId,
  userId: string,
  action: Action
): Promise<Membership> {
  const [row] = await db
    .select({
      role: projectMember.role,
      leftAt: projectMember.leftAt,
      leftSeq: projectMember.leftSeq,
      lastVisitAt: projectMember.lastVisitAt,
      lastVisitSeq: projectMember.lastVisitSeq,
    })
    .from(projectMember)
    .where(isMembership(projectId, userId))
  if (!row) throw noProject()
  if (!can(row.role, action)) {
    throw new RequestError("forbidden", `Your role is ${row.role}`)
  }
  const { role, ...visit } = row
  return { role, visit }
}

/**
 * Passes only if the account may do this in the project, and returns its role.
 * The answer is the same for a project that does not exist and for one that
 * the account has no access to.
 */
export async function requireAccess(
  db: Database,
  projectId: ProjectId,
  userId: string,
  action: Action
): Promise<Role> {
  const role = await roleIn(db, projectId, userId)
  if (!role) throw noProject()
  if (!can(role, action)) {
    throw new RequestError("forbidden", `Your role is ${role}`)
  }
  return role
}

/**
 * Makes others who change the project's members or invitations wait, until the
 * transaction ends. Editing goes on.
 */
const lockMembers = (tx: Database, projectId: ProjectId) =>
  tx
    .select({ id: project.id })
    .from(project)
    .where(eq(project.id, projectId))
    .for("no key update")

/**
 * Changes who can do what in a project. It asks for the permission again after
 * locking, because someone may have just removed whoever is asking.
 */
function changeAccess<T>(
  db: Database,
  projectId: ProjectId,
  actorId: string,
  action: Action,
  change: (tx: Database) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockMembers(tx, projectId)
    await requireAccess(tx, projectId, actorId, action)
    return change(tx)
  })
}

/** Takes the transaction back if it leaves the project without an owner. */
async function requireOwner(tx: Database, projectId: ProjectId) {
  const owners = await tx.$count(
    projectMember,
    and(eq(projectMember.projectId, projectId), eq(projectMember.role, "owner"))
  )
  if (!owners) throw new RequestError("last-owner", "A project needs an owner")
}

/** Someone who may no longer invite must not have a link left to come back. */
const takeBackInvitations = (
  tx: Database,
  projectId: ProjectId,
  userId: string
) =>
  tx
    .delete(invitation)
    .where(
      and(eq(invitation.projectId, projectId), eq(invitation.createdBy, userId))
    )

// Projects

export async function listProjects(
  db: Database,
  userId: string
): Promise<Project[]> {
  const rows = await db
    .select({ project, role: projectMember.role })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .where(and(eq(projectMember.userId, userId), not(isUnfinished(db)!)))
  return rows.map((row) => ({
    ...toProjectRecord(row.project),
    role: row.role,
  }))
}

export async function createProject(
  db: Database,
  userId: string,
  { name, isUpload }: { name: string; isUpload: boolean }
): Promise<Project> {
  const now = Date.now()
  const record = {
    // Made here and not by the client. Refusing an ID that is taken would tell
    // someone that a project exists.
    id: randomUUID() as string as ProjectId,
    name,
    createdAt: now,
    updatedAt: now,
  }
  await db.transaction(async (tx) => {
    await createProjectList(tx).put(record)
    if (isUpload) {
      await tx
        .update(project)
        .set({ isUpload })
        .where(eq(project.id, record.id))
    }
    await tx
      .insert(projectMember)
      .values({ projectId: record.id, userId, role: "owner" })
  })
  return { ...record, role: "owner" }
}

/** Says whether the name is another one than before. */
export async function renameProject(
  db: Database,
  projectId: ProjectId,
  name: string
): Promise<boolean> {
  const renamed = await db
    .update(project)
    .set({ name, updatedAt: new Date() })
    .where(and(eq(project.id, projectId), ne(project.name, name)))
    .returning({ id: project.id })
  return renamed.length > 0
}

export const deleteProject = (
  db: Database,
  projectId: ProjectId,
  actorId: string
) =>
  changeAccess(db, projectId, actorId, "manage", (tx) =>
    createProjectList(tx).delete(projectId)
  )

// Members

export async function listMembers(
  db: Database,
  projectId: ProjectId,
  asker: { id: string; role: Role }
): Promise<Member[]> {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: projectMember.role,
    })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .where(eq(projectMember.projectId, projectId))
    .orderBy(user.name, user.id)
  const seesAll = can(asker.role, "manage")
  return rows.map((row) => ({
    ...row,
    email: seesAll || row.id === asker.id ? row.email : null,
  }))
}

const noMember = () =>
  new RequestError("not-found", "There is no such member in the project")

export const changeRole = (
  db: Database,
  projectId: ProjectId,
  actorId: string,
  userId: string,
  role: Role
) =>
  changeAccess(db, projectId, actorId, "manage", async (tx) => {
    const changed = await tx
      .update(projectMember)
      .set({ role })
      .where(isMembership(projectId, userId))
      .returning()
    if (!changed.length) throw noMember()
    if (!can(role, "manage")) await takeBackInvitations(tx, projectId, userId)
    await requireOwner(tx, projectId)
  })

const takeOut = async (tx: Database, projectId: ProjectId, userId: string) => {
  const removed = await tx
    .delete(projectMember)
    .where(isMembership(projectId, userId))
    .returning()
  if (!removed.length) throw noMember()
  await takeBackInvitations(tx, projectId, userId)
  await requireOwner(tx, projectId)
}

export const removeMember = (
  db: Database,
  projectId: ProjectId,
  actorId: string,
  userId: string
) =>
  changeAccess(db, projectId, actorId, "manage", (tx) =>
    takeOut(tx, projectId, userId)
  )

export const leaveProject = (
  db: Database,
  projectId: ProjectId,
  userId: string
) =>
  changeAccess(db, projectId, userId, "read", (tx) =>
    takeOut(tx, projectId, userId)
  )

// Invitations

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex")

const hasNotExpired = () =>
  or(isNull(invitation.expiresAt), gt(invitation.expiresAt, new Date()))

const isUsable = (token: string) =>
  and(eq(invitation.tokenHash, hashToken(token)), hasNotExpired())

/** Of a project, or those that are only for an account. */
const isFor = (projectId: ProjectId | null) =>
  projectId ? eq(invitation.projectId, projectId) : isNull(invitation.projectId)

const toInvitation = (row: typeof invitation.$inferSelect) =>
  ({
    id: row.id,
    role: row.role,
    createdAt: row.createdAt.getTime(),
    expiresAt: row.expiresAt?.getTime() ?? null,
  }) as Invitation

export async function listInvitations(
  db: Database,
  projectId: ProjectId | null
): Promise<Invitation[]> {
  const rows = await db
    .select()
    .from(invitation)
    .where(and(isFor(projectId), hasNotExpired()))
    .orderBy(invitation.createdAt)
  return rows.map(toInvitation)
}

/** Also deletes those that have expired. */
async function addInvitation(
  tx: Database,
  values: {
    projectId: ProjectId | null
    role: Invitation["role"] | null
    createdBy: string
  },
  days: number | null
) {
  await tx
    .delete(invitation)
    .where(and(isFor(values.projectId), lte(invitation.expiresAt, new Date())))
  const token = randomBytes(32).toString("base64url")
  const createdAt = new Date()
  const [row] = await tx
    .insert(invitation)
    .values({
      id: randomUUID(),
      ...values,
      tokenHash: hashToken(token),
      createdAt,
      expiresAt:
        days === null
          ? null
          : new Date(createdAt.getTime() + days * 24 * 60 * 60 * 1000),
    })
    .returning()
  return { invitation: toInvitation(row!), token }
}

export const createInvitation = (
  db: Database,
  projectId: ProjectId,
  actorId: string,
  { role, days }: { role: Invitation["role"]; days: number | null }
) =>
  changeAccess(db, projectId, actorId, "manage", (tx) =>
    addInvitation(tx, { projectId, role, createdBy: actorId }, days)
  )

export const revokeInvitation = (
  db: Database,
  projectId: ProjectId,
  actorId: string,
  id: string
) =>
  changeAccess(db, projectId, actorId, "manage", async (tx) => {
    await tx
      .delete(invitation)
      .where(and(eq(invitation.projectId, projectId), eq(invitation.id, id)))
  })

// Those that are only for an account. The route asks for an administrator.

export const listServerInvitations = (db: Database) => listInvitations(db, null)

export const createServerInvitation = (
  db: Database,
  actorId: string,
  days: number | null
) =>
  addInvitation(db, { projectId: null, role: null, createdBy: actorId }, days)

export async function revokeServerInvitation(db: Database, id: string) {
  await db.delete(invitation).where(and(isFor(null), eq(invitation.id, id)))
}

const invalidInvitation = () =>
  new RequestError(
    "invitation-invalid",
    "The invitation was used or revoked, or has expired"
  )

export async function viewInvitation(
  db: Database,
  token: string,
  /** Whoever asks, if they are signed in. */
  userId?: string
) {
  const [row] = await db
    .select({ invitation, projectName: project.name, invitedBy: user.name })
    .from(invitation)
    .leftJoin(project, eq(project.id, invitation.projectId))
    .innerJoin(user, eq(user.id, invitation.createdBy))
    .where(isUsable(token))
  if (!row) throw invalidInvitation()
  const { projectName: name, invitedBy } = row
  const { role, expiresAt } = toInvitation(row.invitation)
  const projectId = row.invitation.projectId as ProjectId | null
  const ownRole =
    projectId && userId ? await roleIn(db, projectId, userId) : null
  return {
    invitedBy,
    project: name === null ? null : { name, role, ownRole },
    expiresAt,
  }
}

/**
 * Finds an invitation and keeps others from using or revoking it until the
 * transaction ends. Of two who come at once, the second finds it gone.
 */
export async function holdInvitation(tx: Database, token: string) {
  const [found] = await tx
    .select({ projectId: invitation.projectId })
    .from(invitation)
    .where(isUsable(token))
  if (!found) throw invalidInvitation()
  if (found.projectId) await lockMembers(tx, found.projectId as ProjectId)
  // Those without a project have only their own row to lock.
  const [held] = await tx
    .select()
    .from(invitation)
    .where(isUsable(token))
    .for("update")
  if (!held) throw invalidInvitation()
  return held
}

/** Uses up an invitation from `holdInvitation`, in the same transaction. */
export async function join(
  tx: Database,
  { id, projectId, role }: typeof invitation.$inferSelect,
  userId: string
) {
  await tx.delete(invitation).where(eq(invitation.id, id))
  if (projectId && role) {
    await tx.insert(projectMember).values({ projectId, userId, role })
  }
}

export const acceptInvitation = (
  db: Database,
  userId: string,
  token: string
): Promise<Project | null> =>
  db.transaction(async (tx) => {
    const held = await holdInvitation(tx, token)
    // Whoever accepts one has an account already.
    if (!held.projectId || !held.role) return null
    const projectId = held.projectId as ProjectId
    const current = await roleIn(tx, projectId, userId)
    if (!current) await join(tx, held, userId)
    const record = (await createProjectList(tx).get(projectId))!
    return { ...record, role: current ?? held.role }
  })

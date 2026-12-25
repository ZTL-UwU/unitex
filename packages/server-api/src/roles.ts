import { z } from "zod"

export const roleSchema = z.enum(["owner", "editor", "commenter", "viewer"])
/** What someone is in one project. */
export type Role = z.infer<typeof roleSchema>

/**
 * What each role may do in a project. Everything that asks for permission uses
 * this table: the HTTP routes, the sync server, and screens that hide a button.
 */
const permissions = {
  /** Open the project, its files and its list of members, and leave it. */
  read: ["owner", "editor", "commenter", "viewer"],
  comment: ["owner", "editor", "commenter"],
  /** Change the source, add files and rename the project. */
  edit: ["owner", "editor"],
  /** Invite, remove and change members, and delete the project. */
  manage: ["owner"],
} as const satisfies Record<string, readonly Role[]>

export type Action = keyof typeof permissions

export const can = (role: Role, action: Action): boolean =>
  (permissions[action] as readonly Role[]).includes(role)

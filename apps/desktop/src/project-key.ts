import type { ProjectId } from "@unitex/project-model"
import { z } from "zod"

/** Given by this app when someone adds a server. No server knows it. */
export type ServerId = string & { readonly server: unique symbol }

/**
 * Names a project among those of this computer and of all servers. A server
 * chooses the IDs of its projects, so one can be the same as that of another
 * project, also on purpose. Whatever is kept for a project on this computer has
 * this as its name, and not the project's ID.
 */
export type ProjectKey = string & { readonly project: unique symbol }

// In small letters only: some disks take capitals for the same name.
const id = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"

export const serverIdSchema = z
  .string()
  .regex(new RegExp(`^${id}$`))
  .transform((id) => id as ServerId)

export const projectKeySchema = z
  .string()
  .regex(new RegExp(`^(?:${id}\\.)?${id}$`))
  .transform((key) => key as ProjectKey)

export const keyOf = (project: ProjectId, server: ServerId | null = null) =>
  (server ? `${server}.${project}` : project) as string as ProjectKey

/** The server is null for a project of this computer. */
export function partsOf(key: ProjectKey) {
  const [project, server = null] = key.split(".").reverse()
  return {
    project: project as ProjectId,
    server: server as ServerId | null,
  }
}

/** One project, or all of a server. */
export type Projects = ProjectKey | { server: ServerId }

export const isAmong = (key: ProjectKey, projects: Projects) =>
  typeof projects === "string"
    ? key === projects
    : partsOf(key).server === projects.server

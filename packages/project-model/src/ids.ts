import { z } from "zod"

import type { Brand } from "./brand.ts"

/**
 * Every identifier is a lower-case UUID. It is made once, by whoever creates
 * the thing, and never reused, so clients can create things while offline.
 */
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "Not a lower-case UUID")

/** A project. It also names the project's Yjs document. */
export type ProjectId = Brand<string, "ProjectId">
export const projectIdSchema = uuid.transform((id) => id as ProjectId)

/** A file, for as long as it exists. Renaming and moving keep it. */
export type FileId = Brand<string, "FileId">
export const fileIdSchema = uuid.transform((id) => id as FileId)

/** A moment in a project's history that has a name. */
export type VersionId = Brand<string, "VersionId">
export const versionIdSchema = uuid.transform((id) => id as VersionId)

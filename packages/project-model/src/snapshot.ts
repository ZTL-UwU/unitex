import { z } from "zod"

import { bytesSchema, contentHashSchema } from "./bytes.ts"
import { projectPathSchema } from "./path.ts"
import { requirementSchema } from "./requirement.ts"

/** A file's whole content. A binary file brings its hash, for cache keys. */
export const fileContentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string() }),
  z.strictObject({
    kind: z.literal("binary"),
    hash: contentHashSchema,
    bytes: bytesSchema,
  }),
])
export type FileContent = z.infer<typeof fileContentSchema>

export const snapshotFileSchema = z.strictObject({
  path: projectPathSchema,
  content: fileContentSchema,
})
export type SnapshotFile = z.infer<typeof snapshotFileSchema>

/**
 * Every file at one moment, as compilers and exports read it. No two paths
 * clash, and `requirement.main` is one of the files.
 */
export const projectSnapshotSchema = z.strictObject({
  requirement: requirementSchema,
  files: z.array(snapshotFileSchema),
})
export type ProjectSnapshot = z.infer<typeof projectSnapshotSchema>

/**
 * One step from a snapshot to a later one. A list of changes applies in order.
 * Writing replaces the whole file. A rename is a delete and a write.
 */
export const fileChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("write"),
    path: projectPathSchema,
    content: fileContentSchema,
  }),
  z.strictObject({ type: z.literal("delete"), path: projectPathSchema }),
])
export type FileChange = z.infer<typeof fileChangeSchema>

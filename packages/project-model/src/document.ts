import { z } from "zod"

import { contentHashSchema } from "./bytes.ts"
import { fileIdSchema } from "./ids.ts"
import { projectPathSchema } from "./path.ts"
import { targetSchema } from "./requirement.ts"

/**
 * The shape of a project's Yjs document.
 *
 * ```
 * doc.getMap("meta")    schemaVersion   number
 *                       target          Target, one plain object
 *                       main            FileId
 * doc.getMap("files")   <FileId>        Y.Map
 *                         path          string
 *                         text          Y.Text                 text files
 *                         blob          { hash, size }         binary files
 * ```
 *
 * - `target` and `blob` are plain objects set as a whole, so two people
 *   changing them at once cannot produce a mixture.
 * - `main` is a file ID, so renaming the main file does not break it.
 * - A file is text or binary for life. Replacing one with the other makes a
 *   new file ID.
 * - Folders are not stored. One exists while a file's path goes through it.
 * - Text uses LF line endings.
 * - The creator fills in `meta` before anyone else gets the document. No one
 *   fills in a missing `meta` afterwards, because two people doing so would
 *   overwrite each other.
 * - The project's name is not here but in its `ProjectRecord`, so listing
 *   projects does not open their documents.
 *
 * Collaborators can write anything into a Yjs map. Check `meta.toJSON()` and
 * each file's `toJSON()` with the schemas below, and leave out files that fail.
 * Two files can also end up with clashing paths. `project-model` settles both,
 * in the same way on every machine; nothing else reads the maps directly.
 */
export const documentMaps = { meta: "meta", files: "files" } as const

/**
 * Raised when an older app would misread or damage a newer document. An app
 * does not open a document with a higher number, and says it needs an update.
 */
export const DOCUMENT_SCHEMA_VERSION = 1

export const documentMetaSchema = z.strictObject({
  schemaVersion: z.int().min(1),
  target: targetSchema,
  main: fileIdSchema,
})
export type DocumentMeta = z.infer<typeof documentMetaSchema>

export const blobReferenceSchema = z.strictObject({
  hash: contentHashSchema,
  /** In bytes. A claim by whoever added the file. */
  size: z.int().min(0),
})
export type BlobReference = z.infer<typeof blobReferenceSchema>

/** One entry of `files`, as `toJSON()` returns it. */
export const documentFileSchema = z.union([
  z.strictObject({ path: projectPathSchema, text: z.string() }),
  z.strictObject({ path: projectPathSchema, blob: blobReferenceSchema }),
])
export type DocumentFile = z.infer<typeof documentFileSchema>

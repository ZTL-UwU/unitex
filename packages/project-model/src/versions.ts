import * as Y from "yjs"

import type { ProjectId, VersionId } from "./ids.ts"
import {
  openStoredProject,
  type OpenProblem,
  type OperationProblem,
  type Project,
} from "./project.ts"
import {
  savedVersionSchema,
  type DocumentStore,
  type SavedVersion,
} from "./storage.ts"

/**
 * Saves the project as it is at the moment of this call. Without a name it
 * counts as one of the versions that the app saves by itself; the caller
 * decides how often. `DocumentStore.listVersions` lists them.
 *
 * A version refers to binary files by hash. Keep those in the `BlobStore` as
 * long as the version.
 */
export async function saveVersion(
  store: DocumentStore,
  id: ProjectId,
  project: Project,
  name: string | null = null
): Promise<SavedVersion> {
  const state = Y.encodeStateAsUpdate(project.doc)
  const version = savedVersionSchema.parse({
    id: crypto.randomUUID() as VersionId,
    createdAt: Date.now(),
    name,
  })
  await store.saveVersion(id, version, state)
  return version
}

export type RestoreResult =
  | { ok: true }
  | {
      ok: false
      problem: { type: "no-version" } | OpenProblem | OperationProblem
    }

/**
 * Makes the project the same as in a saved version, as one new edit that syncs
 * like any other. What others are typing at that moment stays, unless its file
 * is not in the version. Call `saveVersion` first if the present state should
 * remain available, because the document itself cannot bring it back.
 */
export async function restoreVersion(
  store: DocumentStore,
  id: ProjectId,
  project: Project,
  version: VersionId
): Promise<RestoreResult> {
  const state = await store.loadVersion(id, version)
  if (!state) return { ok: false, problem: { type: "no-version" } }
  const saved = openStoredProject([state])
  if (!saved.ok) return saved
  const result = project.restoreFrom(saved.project)
  saved.project.doc.destroy()
  return result
}

// Neither DOM nor Node types here. Both provide this.
declare const crypto: { randomUUID(): string }

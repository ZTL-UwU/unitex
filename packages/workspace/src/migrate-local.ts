import {
  bytesSchema,
  openStoredProject,
  projectRecordSchema,
  savedVersionSchema,
  type ContentHash,
  type ProjectId,
  type Bytes,
  type ProjectRecord,
  type ProjectStorage,
  type SavedVersion,
} from "@unitex/project-model"

/** A single transaction, returning false when that ID is already in use. */
export interface MigrationTarget extends ProjectStorage {
  importProject(
    record: ProjectRecord,
    updates: Bytes[],
    versions: SavedVersion[],
    states: Bytes[]
  ): Promise<boolean>
}

async function same(bytes: Bytes, copy: Bytes | null) {
  if (!copy || bytes.length !== copy.length) return false
  // Give Chromium a chance to paint while checking a large file.
  const step = 4 * 1024 * 1024
  for (let start = 0; start < bytes.length; start += step) {
    if (start) await new Promise((resolve) => setTimeout(resolve, 0))
    const end = Math.min(start + step, bytes.length)
    for (let i = start; i < end; i++) if (bytes[i] !== copy[i]) return false
  }
  return true
}

/** The desktop shell holds the profile lock and gates every reader and
 * writer until this finishes. Nothing in the source changes during the copy. */
export async function copyLocalProjects(
  source: ProjectStorage,
  target: MigrationTarget
) {
  const verified = new Map<ContentHash, number>()
  const copied: ProjectId[] = []
  const records = await source.projects.list()
  for (const record of records) {
    try {
      await copy(record)
      copied.push(record.id)
    } catch (error) {
      if (
        !(error instanceof MigrationIssue) &&
        !(error instanceof Error && error.message === "limit")
      )
        throw error
      console.warn("Kept local project in IndexedDB", record.id, error.message)
    }
  }
  return {
    copied,
    verified: verified.keys(),
    complete: copied.length === records.length,
  }

  // Inspect both current and historical documents. A missing file should
  // hold back only projects that need it, even if several share it.
  async function checkFiles(updates: Bytes[]) {
    if (updates.some((bytes) => !bytesSchema.safeParse(bytes).success))
      throw new MigrationIssue("invalid update")
    const opened = openStoredProject(updates)
    if (!opened.ok) throw new MigrationIssue(opened.problem.type)
    try {
      for (const file of opened.project.view.files) {
        if (file.kind !== "binary") continue
        const { hash, size } = file.blob
        if (verified.get(hash) === size) continue
        const bytes = await source.blobs.get(hash)
        if (!bytes || bytes.length !== size)
          throw new MigrationIssue("damaged file")
        if (
          !(await target.blobs.has(hash)) &&
          (await target.blobs.put(bytes)) !== hash
        )
          throw new MigrationIssue("file hash mismatch")
        if (!(await same(bytes, await target.blobs.get(hash))))
          throw new MigrationIssue("file mismatch")
        verified.set(hash, size)
      }
    } finally {
      opened.project.doc.destroy()
    }
  }

  async function copy(record: ProjectRecord) {
    if (!projectRecordSchema.strict().safeParse(record).success)
      throw new MigrationIssue("invalid record")
    const { id } = record
    const log = await source.documents.load(id)
    await checkFiles(log.updates)
    const history = await source.documents.listVersions(id)
    const states: Bytes[] = []
    for (const version of history) {
      if (!savedVersionSchema.strict().safeParse(version).success)
        throw new MigrationIssue("invalid version")
      const state = await source.documents.loadVersion(id, version.id)
      if (!state) throw new MigrationIssue("missing version")
      await checkFiles([state])
      states.push(state)
    }
    const added = await target.importProject(
      record,
      log.updates,
      history,
      states
    )
    // A kill after COMMIT leaves an existing copy. A different project with
    // this ID is a conflict. Neither copy can safely be discarded in that case.
    const copy = await target.projects.get(id)
    const stored = await target.documents.load(id)
    const saved = await target.documents.listVersions(id)
    const mismatch = () => new MigrationIssue(added ? "damaged" : "conflict")
    if (
      !copy ||
      copy.id !== id ||
      copy.name !== record.name ||
      copy.createdAt !== record.createdAt ||
      copy.updatedAt !== record.updatedAt ||
      stored.updates.length !== log.updates.length ||
      saved.length !== history.length
    )
      throw mismatch()
    for (const [i, bytes] of log.updates.entries())
      if (!(await same(bytes, stored.updates[i]!))) throw mismatch()
    for (const [i, version] of history.entries()) {
      const other = saved[i]!
      if (
        version.id !== other.id ||
        version.name !== other.name ||
        version.createdAt !== other.createdAt ||
        !(await same(
          states[i]!,
          await target.documents.loadVersion(id, version.id)
        ))
      )
        throw mismatch()
    }
  }
}

export class MigrationIssue extends Error {}

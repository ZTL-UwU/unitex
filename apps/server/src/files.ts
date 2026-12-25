import { hashContent, type BlobStore } from "@unitex/project-model"
import { MAX_FILE_BYTES } from "@unitex/server-api"
import { and, eq, inArray } from "drizzle-orm"

import type { Handlers } from "./api.ts"
import { isMissingReference, type Database } from "./database.ts"
import { noProject, RequestError } from "./http.ts"
import { requireAccess } from "./projects.ts"
import { projectFile } from "./schema.ts"

/** An upload is in memory until it is complete. */
const UPLOADS_AT_ONCE = 8
const UPLOADS_AT_ONCE_PER_ACCOUNT = 2
/** Seconds after which there may be room again. */
const RETRY_AFTER = 5

/** Counts uploads. Returns what ends one, or throws if there are too many. */
function createUploadLimit() {
  let total = 0
  const perAccount = new Map<string, number>()
  return (account: string) => {
    const own = perAccount.get(account) ?? 0
    if (total >= UPLOADS_AT_ONCE || own >= UPLOADS_AT_ONCE_PER_ACCOUNT) {
      throw new RequestError(
        "too-many-requests",
        "Too many uploads at once",
        RETRY_AFTER
      )
    }
    total++
    perAccount.set(account, own + 1)
    return () => {
      total--
      const left = perAccount.get(account)! - 1
      if (left) perAccount.set(account, left)
      else perAccount.delete(account)
    }
  }
}

/**
 * The files of projects. `BlobStore` keeps each content once for the whole
 * server, and the table `project_file` says which project may read it.
 */
export function createFileRoutes(db: Database, blobs: BlobStore) {
  const startUpload = createUploadLimit()

  return {
    async findMissingFiles({ params: { project }, body: { hashes } }) {
      const rows = await db
        .select({ hash: projectFile.hash })
        .from(projectFile)
        .where(
          and(
            eq(projectFile.projectId, project),
            inArray(projectFile.hash, hashes)
          )
        )
      const present = new Set(rows.map((row) => row.hash))
      return { missing: hashes.filter((hash) => !present.has(hash)) }
    },

    async uploadFile({ params: { project, hash }, account, readBytes }) {
      const endUpload = startUpload(account.id)
      try {
        const bytes = await readBytes(MAX_FILE_BYTES)
        if ((await hashContent(bytes)) !== hash) {
          throw new RequestError(
            "hash-mismatch",
            "The content does not have this hash"
          )
        }
        // Sending it can take minutes, and the access may be gone by now.
        await requireAccess(db, project, account.id, "edit")
        // Stored again even if some project has it. That tells the clean-up of
        // unused files that it is in use, and does not tell the sender anything.
        await blobs.put(bytes)
        await db
          .insert(projectFile)
          .values({ projectId: project, hash, size: bytes.length })
          .onConflictDoNothing()
      } catch (error) {
        throw isMissingReference(error) ? noProject() : error
      } finally {
        endUpload()
      }
    },

    async downloadFile({ params: { project, hash } }) {
      const missing = () =>
        new RequestError("not-found", "The project has no such file")
      const [row] = await db
        .select({ hash: projectFile.hash })
        .from(projectFile)
        .where(
          and(eq(projectFile.projectId, project), eq(projectFile.hash, hash))
        )
      if (!row) throw missing()
      const bytes = await blobs.get(hash)
      if (!bytes) {
        console.error(`File ${hash} is missing from storage`)
        throw missing()
      }
      return new Response(bytes, {
        headers: {
          // Someone else chose the content. Nothing here says what it is, and
          // `app.ts` tells browsers not to guess, so it is never a page.
          "content-type": "application/octet-stream",
          "content-disposition": "attachment",
        },
      })
    },
  } satisfies Partial<Handlers>
}

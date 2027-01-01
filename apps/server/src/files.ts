import {
  type BlobStore,
  type ContentHash,
  type ProjectId,
} from "@unitex/project-model"
import { MAX_FILE_BYTES } from "@unitex/server-api"
import { and, eq, inArray } from "drizzle-orm"

import type { Handlers } from "./api.ts"
import { hashBytes } from "./blobs/hash.ts"
import { checkedParts, type FileStore } from "./blobs/index.ts"
import {
  isMissingReference,
  logError,
  patiently,
  type Database,
} from "./database.ts"
import { noProject, RequestError } from "./http.ts"
import { sendInParts } from "./package-routes.ts"
import { requireAccess } from "./projects.ts"
import { projectFile } from "./schema.ts"
import { lockForUpload } from "./storage.ts"

/** An upload is in memory until it is complete. */
const UPLOADS_AT_ONCE = 8
const UPLOADS_AT_ONCE_PER_ACCOUNT = 2
/** Seconds after which there may be room again. */
const RETRY_AFTER = 5

/** The clean-up can only take a file away once, unless something is wrong. */
const STORE_ATTEMPTS = 3

/** 50 MiB at 240 kbit/s, as long as an upload may take. */
const DOWNLOAD_TIMEOUTS = { stallMs: 60_000, totalMs: 30 * 60_000 }

/** Counts uploads. Returns what ends one, or throws if there are too many. */
export function createUploadLimit() {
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

const hasFile = async (db: Database, project: ProjectId, hash: ContentHash) =>
  (await db.$count(
    projectFile,
    and(eq(projectFile.projectId, project), eq(projectFile.hash, hash))
  )) > 0

/**
 * The store as code that works for one project may see it. Collaborators can
 * write any hash into a document, also that of another project's file.
 */
export const projectBlobs = (
  db: Database,
  blobs: BlobStore,
  project: ProjectId
): BlobStore =>
  Object.create(blobs, {
    get: {
      value: async (hash: ContentHash) =>
        (await hasFile(db, project, hash)) ? blobs.get(hash) : null,
    },
  }) as BlobStore

/** A full disk, say, or an S3 that is down. The server goes on without. */
function storageFailed(error: unknown): never {
  logError("The storage of files failed", error)
  throw new RequestError(
    "storage-unavailable",
    "The server cannot store or read files at the moment"
  )
}

/**
 * Stores a file and then runs `addRow`, which records that it is in use.
 *
 * The clean-up can delete the file until that is recorded, and storing takes
 * too long for a transaction. So only the second step has one: with a lock
 * that keeps the clean-up away, it checks that the file is still there.
 */
async function storeFile(
  db: Database,
  blobs: BlobStore,
  { bytes, hash }: { bytes: Uint8Array; hash: ContentHash },
  addRow: (tx: Database) => Promise<unknown>
) {
  for (let attempt = 1; attempt <= STORE_ATTEMPTS; attempt++) {
    await blobs.put(bytes).catch(storageFailed)
    const isAdded = await db.transaction(async (tx) => {
      await lockForUpload(tx, hash).catch(storageFailed)
      if (!(await blobs.has(hash).catch(storageFailed))) return false
      await addRow(tx)
      return true
    }, patiently)
    if (isAdded) return
  }
  storageFailed(new Error("A file was deleted each time it was stored"))
}

/**
 * The files of projects. `BlobStore` keeps each content once for the whole
 * server, and the table `project_file` says which project may read it.
 */
export function createFileRoutes(
  db: Database,
  blobs: FileStore,
  directDownloads: boolean
) {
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
        if ((await hashBytes(bytes)) !== hash) {
          throw new RequestError(
            "hash-mismatch",
            "The content does not have this hash"
          )
        }
        // Sending it can take minutes, and the access may be gone by now.
        await requireAccess(db, project, account.id, "edit")
        // Stored again even if some project has it. That tells the clean-up of
        // unused files that it is in use, and does not tell the sender anything.
        await storeFile(db, blobs, { bytes, hash }, (tx) =>
          tx
            .insert(projectFile)
            .values({ projectId: project, hash, size: bytes.length })
            .onConflictDoNothing()
        )
      } catch (error) {
        throw isMissingReference(error) ? noProject() : error
      } finally {
        endUpload()
      }
    },

    async downloadFile({ request, outgoing, params: { project, hash } }) {
      const missing = () =>
        new RequestError("not-found", "The project has no such file")
      const [row] = await db
        .select({ size: projectFile.size })
        .from(projectFile)
        .where(
          and(eq(projectFile.projectId, project), eq(projectFile.hash, hash))
        )
      if (!row) throw missing()
      const { searchParams } = new URL(request.url)
      if (
        directDownloads &&
        blobs.links &&
        searchParams.get("direct") === "1"
      ) {
        const location = await blobs.links.to(hash).catch(storageFailed)
        return new Response(null, { status: 302, headers: { location } })
      }
      const stored = await blobs.read(hash).catch(storageFailed)
      if (!stored) {
        console.error(`File ${hash} is missing from storage`)
        throw missing()
      }
      let body: ReadableStream<Uint8Array> | null = null
      // The framework would leave the body of an answer to HEAD open.
      if (request.method === "HEAD") await stored.cancel()
      else {
        body = sendInParts(checkedParts(stored, { hash, size: row.size }), {
          timeouts: DOWNLOAD_TIMEOUTS,
          end: () => {},
          // The status is sent already, so all it can do is break off.
          onError: (error) => logError("A download broke off", error),
          disconnect: outgoing && (() => outgoing.destroy()),
        })
      }
      return new Response(body, {
        headers: {
          // Someone else chose the content. Nothing here says what it is, and
          // `app.ts` tells browsers not to guess, so it is never a page.
          "content-type": "application/octet-stream",
          "content-length": String(row.size),
          "content-disposition": "attachment",
        },
      })
    },
  } satisfies Partial<Handlers>
}

import { randomBytes } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import {
  contentHashSchema,
  type BlobStore,
  type ContentHash,
} from "@unitex/project-model"
import { eq, sql } from "drizzle-orm"

import {
  createDiskBlobStore,
  createS3BlobStore,
  createS3Reader,
  deleteUnusedBlobs,
  type FileStore,
} from "./blobs/index.ts"
import { ConfigError, type Config } from "./config.ts"
import { logError, patiently, type Database } from "./database.ts"
import { projectFile } from "./schema.ts"
import { deleteUnfinished } from "./uploads.ts"

const HOUR_MS = 60 * 60_000
/** Clocks of S3 and of this server differ, and an upload takes a while. */
const UNUSED_FOR_MS = 24 * HOUR_MS
const CLEAN_UP_EVERY_MS = 24 * HOUR_MS
/** Not at the start, when everyone connects again. */
const FIRST_CLEAN_UP_MS = 10 * 60_000

/** Where uploaded files go. Rejects if it can't keep them. */
export async function openBlobStore({
  dataFolder,
  s3,
  directDownloads,
  origin,
}: Pick<
  Config,
  "dataFolder" | "s3" | "directDownloads" | "origin"
>): Promise<FileStore> {
  const folder = join(dataFolder, "files")
  try {
    const store = s3 ? createS3BlobStore(s3) : createDiskBlobStore(folder)
    await tryOut(store, directDownloads ? origin : null)
    return store
  } catch (error) {
    const place = s3
      ? `the bucket of UNITEX_S3_ENDPOINT and UNITEX_S3_BUCKET`
      : `${folder}, which is in UNITEX_DATA_FOLDER`
    throw new ConfigError(
      `Cannot start:\n  Files can't be kept in ${place}: ${reasonOf(error)}`
    )
  }
}

/**
 * Rejects if packages can't be kept. The proxy itself goes on without its
 * cache, so nobody would notice how slow each build is.
 */
export const checkPackagesFolder = (folder: string) =>
  checkCache(
    folder,
    "Packages",
    "UNITEX_PACKAGES_FOLDER or in UNITEX_DATA_FOLDER"
  )

/** Rejects if TeX Live's files can't be read, or not be kept. */
export async function checkTexlive({
  texliveFolder,
  texliveSource,
}: Pick<Config, "texliveFolder" | "texliveSource">) {
  if (texliveSource) {
    try {
      // Refuses an address that cannot be made from the settings.
      if (typeof texliveSource.from !== "string")
        createS3Reader(texliveSource.from)
    } catch (error) {
      throw new ConfigError(
        `Cannot start:\n  UNITEX_TEXLIVE_S3_ENDPOINT, _BUCKET and _ADDRESSING don't fit together: ${reasonOf(error)}`
      )
    }
    await checkCache(
      texliveSource.cacheFolder,
      "TeX Live's files",
      "in UNITEX_DATA_FOLDER"
    )
  }
  if (!texliveFolder) return
  try {
    const text = await readFile(join(texliveFolder, "version"), "utf8")
    const version = contentHashSchema.safeParse(text.trim())
    if (!version.success) throw new Error("its file version has no hash")
    await readFile(join(texliveFolder, version.data))
  } catch (error) {
    throw new ConfigError(
      `Cannot start:\n  There is no TeX Live bundle in ${texliveFolder}, which is UNITEX_TEXLIVE_FOLDER: ${reasonOf(error)}`
    )
  }
}

async function checkCache(folder: string, what: string, setting: string) {
  const file = join(folder, `${randomBytes(8).toString("hex")}.tmp`)
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(file, "")
    await rm(file)
  } catch (error) {
    throw new ConfigError(
      `Cannot start:\n  ${what} can't be kept in ${folder}, which is ${setting}: ${reasonOf(error)}`
    )
  }
}

/** Everything that the server needs, so also the rights to list and delete. */
async function tryOut(store: FileStore, linksFor: string | null) {
  // Random, because deleting it must not delete a file of someone.
  const hash = await store.put(randomBytes(32))
  if (!(await store.get(hash))) throw new Error("What was written is not there")
  if (linksFor) await tryLink(store, hash, linksFor)
  for await (const file of store.list()) if (file) break
  await store.delete(hash)
}

/** Only a warning, because the app then asks this server for its files. */
async function tryLink(store: FileStore, hash: ContentHash, origin: string) {
  const problem = await (async () => {
    const response = await fetch(await store.links!.to(hash), {
      headers: { origin },
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel()
    if (!response.ok) return `it answered with status ${response.status}`
    const allowed = response.headers.get("access-control-allow-origin")
    if (allowed === "*" || allowed === origin) return null
    return `its CORS policy has to allow GET from ${origin}`
  })().catch(() => "there was no answer")
  if (problem) {
    console.warn(
      `Browsers can't download from the bucket, so files go through this server: ${problem}`
    )
  }
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const message = error.message || (error as { code?: string }).code
  // `fetch` only says further inside why there was no connection.
  return error.cause ? `${message}: ${reasonOf(error.cause)}` : String(message)
}

/** Postgres locks numbers. Two hashes with the same one only wait for nothing. */
const lockNumber = (hash: string) =>
  sql`${BigInt.asIntN(64, BigInt(`0x${hash.slice(0, 16)}`)).toString()}::bigint`

/**
 * Until the transaction ends, the clean-up leaves the file alone. Waits if it
 * is deleting just this one. Uploads of the same file don't wait for each other.
 */
export async function lockForUpload(tx: Database, hash: string) {
  // Longer than S3 may take to delete one file.
  await tx.execute(sql`set local lock_timeout = '60s'`)
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(${lockNumber(hash)})`
  )
}

/**
 * Deletes files that no project has, also those of deleted projects.
 *
 * One gap is left: if the lock is lost while S3 is deleting a file, and someone
 * uploads that same file in this moment, it is gone although it has a row.
 */
export async function cleanUp(
  db: Database,
  blobs: BlobStore,
  olderThan = Date.now() - UNUSED_FOR_MS
) {
  return deleteUnusedBlobs<Database>(blobs, {
    olderThan,
    exclusively: (hash, work) =>
      db.transaction(async (tx) => {
        const { rows } = (await tx.execute(
          sql`select pg_try_advisory_xact_lock(${lockNumber(hash)}) as locked`
        )) as { rows: { locked: boolean }[] }
        // If not, someone is uploading it at this moment.
        if (rows[0]!.locked) await work(tx)
      }, patiently),
    async isUsed(hash, tx) {
      const rows = await tx
        .select({ hash: projectFile.hash })
        .from(projectFile)
        .where(eq(projectFile.hash, hash))
        .limit(1)
      return rows.length > 0
    },
  })
}

/** Cleans up once a day. Returns what stops it. */
export function startCleanUp(db: Database, blobs: BlobStore): () => void {
  const run = async () => {
    try {
      // First, so that nothing uses their files any more.
      const uploads = await deleteUnfinished(db, Date.now() - UNUSED_FOR_MS)
      if (uploads) console.log(`Deleted ${uploads} uploads that broke off`)
      const { deleted } = await cleanUp(db, blobs)
      if (deleted) console.log(`Deleted ${deleted} files that no project uses`)
    } catch (error) {
      logError("Could not clean up unused files", error)
    }
    schedule(CLEAN_UP_EVERY_MS)
  }
  let timer: NodeJS.Timeout
  const schedule = (ms: number) => {
    timer = setTimeout(() => void run(), ms).unref()
  }
  schedule(FIRST_CLEAN_UP_MS)
  return () => clearTimeout(timer)
}

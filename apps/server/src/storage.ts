import { randomBytes } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import {
  contentHashSchema,
  projectIdSchema,
  type Bytes,
} from "@unitex/project-model"
import { and, eq, sql } from "drizzle-orm"

import {
  createDiskStores,
  createS3Stores,
  deleteUnusedBlobs,
  type FileStores,
  type LinkedFileStore,
} from "./blobs/index.ts"
import { hashBytes } from "./blobs/hash.ts"
import { ConfigError, type Config } from "./config.ts"
import { logError, patiently, type Database } from "./database.ts"
import { projectFile } from "./schema.ts"
import { texliveLinks } from "./texlive.ts"
import { deleteUnfinished } from "./uploads.ts"

const HOUR_MS = 60 * 60_000
/** Clocks of S3 and of this server differ, and an upload takes a while. */
const UNUSED_FOR_MS = 24 * HOUR_MS
const CLEAN_UP_EVERY_MS = 24 * HOUR_MS
/** Not at the start, when everyone connects again. */
const FIRST_CLEAN_UP_MS = 10 * 60_000

/** Where uploaded files go. Rejects if it can't keep them. */
export async function openFileStores({
  dataFolder,
  s3,
  origin,
}: Pick<Config, "dataFolder" | "s3" | "origin">): Promise<FileStores> {
  const folder = join(dataFolder, "files")
  try {
    const stores = s3 ? createS3Stores(s3) : createDiskStores(folder)
    await tryOut(stores, origin)
    return stores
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
export async function checkPackagesFolder(folder: string) {
  const file = join(folder, `${randomBytes(8).toString("hex")}.tmp`)
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(file, "")
    await rm(file)
  } catch (error) {
    throw new ConfigError(
      `Cannot start:\n  Packages can't be kept in ${folder}, which is UNITEX_PACKAGES_FOLDER or in UNITEX_DATA_FOLDER: ${reasonOf(error)}`
    )
  }
}

/** Rejects if TeX Live's files can't be read, by us or by browsers. */
export async function checkTexlive({
  texliveFolder,
  texliveSource,
  origin,
}: Pick<Config, "texliveFolder" | "texliveSource" | "origin">) {
  if (texliveSource) {
    let links: ReturnType<typeof texliveLinks>
    try {
      links = texliveLinks(texliveSource)
    } catch (error) {
      throw new ConfigError(
        `Cannot start:\n  UNITEX_TEXLIVE_S3_ENDPOINT, _BUCKET and _ADDRESSING don't fit together: ${reasonOf(error)}`
      )
    }
    const { url } = await links.to(texliveSource.version)
    return checkTexliveLink(url, texliveSource.version, origin)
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

/**
 * Nobody could build LaTeX if browsers did not get the first file. Everything
 * else works without, so a host that is only down does not stop the server.
 */
async function checkTexliveLink(link: string, version: string, origin: string) {
  let problem = ""
  for (let attempt = 1; attempt <= LINK_ATTEMPTS; attempt++) {
    if (attempt > 1) await pause((attempt - 1) * 500)
    try {
      const response = await fetch(link, {
        headers: { origin },
        // The policy of the page does not allow browsers to go on elsewhere.
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      })
      const bytes = new Uint8Array(await response.arrayBuffer())
      problem = `it answered with status ${response.status}`
      if (response.status === 429 || response.status >= 500) continue
      if (response.ok) {
        if (!isAllowed(response, origin)) {
          problem = `its CORS policy has to allow GET from ${origin}`
        } else if ((await hashBytes(bytes)) !== version) {
          problem = "what it has is not the file of UNITEX_TEXLIVE_VERSION"
        } else return
      }
    } catch (error) {
      problem = `there was no answer: ${reasonOf(error)}`
      continue
    }
    throw new ConfigError(
      `Cannot start:\n  Browsers can't get TeX Live's files from UNITEX_TEXLIVE_S3_ENDPOINT or UNITEX_TEXLIVE_URL: ${problem}`
    )
  }
  console.warn(
    `TeX Live's files can't be reached, so LaTeX may not build: ${problem}`
  )
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const isAllowed = ({ headers }: Response, origin: string) =>
  ["*", origin].includes(headers.get("access-control-allow-origin") ?? "")

/** No project has this ID, so nobody loses a file. */
const nobodys = projectIdSchema.parse("00000000-0000-4000-8000-000000000000")

const LINK_ATTEMPTS = 3

/** Everything that the server needs, so also the rights to list and delete. */
async function tryOut(stores: FileStores, origin: string) {
  const store = stores.of(nobodys)
  const bytes = new Uint8Array(randomBytes(32))
  const hash = await store.put(bytes)
  try {
    if (!(await store.get(hash)))
      throw new Error("What was written is not there")
    for (let attempt = 1; store.links; attempt++) {
      try {
        await tryLinks(store.links, bytes, origin)
        break
      } catch (error) {
        // One bad answer is no reason to stay down.
        if (attempt === LINK_ATTEMPTS) throw error
        await pause(attempt * 500)
      }
    }
    for await (const file of stores.list()) if (file) break
  } finally {
    await store.delete(hash)
  }
}

/** Without working links nobody could open or add a file, so this rejects. */
async function tryLinks(
  { toRead, toWrite }: LinkedFileStore["links"],
  bytes: Bytes,
  origin: string
) {
  const hash = await hashBytes(bytes)
  const ask = async (method: string, link: string, init: RequestInit = {}) => {
    const response = await fetch(link, {
      method,
      ...init,
      headers: { origin, ...(init.headers as Record<string, string>) },
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel()
    return response
  }
  const link = await toWrite(hash, bytes.length)
  const longer = new Uint8Array([...bytes, 0])
  if ((await ask("PUT", link, { body: longer })).ok) {
    console.warn(
      "The bucket takes more bytes than a link allows, so a member of a project can fill it. Files of more than 50 MiB are still not added."
    )
  }
  const put = await ask("PUT", link, { body: bytes })
  if (!put.ok) throw new Error(`a link to upload got status ${put.status}`)
  const got = await ask("GET", await toRead(hash))
  if (!got.ok) throw new Error(`a link to download got status ${got.status}`)
  // Browsers ask this before they send a file.
  const before = await ask("OPTIONS", link, {
    headers: { "access-control-request-method": "PUT" },
  })
  const methods = before.headers.get("access-control-allow-methods") ?? ""
  if (
    !isAllowed(got, origin) ||
    !isAllowed(before, origin) ||
    !/\bPUT\b|\*/.test(methods)
  ) {
    throw new Error(`its CORS policy has to allow GET and PUT from ${origin}`)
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
  stores: FileStores,
  olderThan = Date.now() - UNUSED_FOR_MS
) {
  return deleteUnusedBlobs<Database>(stores, {
    olderThan,
    exclusively: ({ hash }, work) =>
      db.transaction(async (tx) => {
        const { rows } = (await tx.execute(
          sql`select pg_try_advisory_xact_lock(${lockNumber(hash)}) as locked`
        )) as { rows: { locked: boolean }[] }
        // If not, someone is uploading it at this moment.
        if (rows[0]!.locked) await work(tx)
      }, patiently),
    async isUsed({ project, hash }, tx) {
      const rows = await tx
        .select({ hash: projectFile.hash })
        .from(projectFile)
        .where(
          and(eq(projectFile.projectId, project), eq(projectFile.hash, hash))
        )
        .limit(1)
      return rows.length > 0
    },
  })
}

/** Cleans up once a day. Returns what stops it. */
export function startCleanUp(db: Database, stores: FileStores): () => void {
  const run = async () => {
    try {
      // First, so that nothing uses their files any more.
      const uploads = await deleteUnfinished(db, Date.now() - UNUSED_FOR_MS)
      if (uploads) console.log(`Deleted ${uploads} uploads that broke off`)
      const { deleted } = await cleanUp(db, stores)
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

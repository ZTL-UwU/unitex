import { randomUUID } from "node:crypto"
import { constants as fsConstants } from "node:fs"
import {
  lstat,
  mkdir,
  open,
  opendir,
  readdir,
  rename,
  unlink,
} from "node:fs/promises"
import path from "node:path"

import {
  contentHashSchema,
  projectIdSchema,
  type Bytes,
  type ContentHash,
  type StoredBlob,
} from "@unitex/project-model"

import { streamOf, type DiskFileStore, type FileStores } from "./file-store.ts"
import { hashBytes } from "./hash.ts"

const DIR_MODE = 0o700
const FILE_MODE = 0o600
const PART_BYTES = 256 * 1024
const STALE_TMP_MS = 60 * 60 * 1000
const SHARD_PATTERN = /^[0-9a-f]{2}$/
const TMP_PATTERN =
  /^\.tmp-[0-9a-f]{64}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Gives each project a folder with its ID as the name. */
export function createDiskStores(folder: string): FileStores {
  const of: FileStores["of"] = (project) =>
    createDiskBlobStore(path.join(folder, project))
  return {
    of,
    async *list() {
      for (const name of await namesIn(folder)) {
        const project = projectIdSchema.safeParse(name).data
        if (!project) continue
        for await (const file of of(project).list()) yield { ...file, project }
      }
    },
  }
}

const namesIn = (folder: string) =>
  readdir(folder).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return []
    throw new Error("Failed to list file stores", { cause: error })
  })

/** Stores files under `<folder>/<hash[0..2]>/<hash>` with crash-safe atomic writes. */
export function createDiskBlobStore(folder: string): DiskFileStore {
  const root = path.resolve(folder)
  const syncedShards = new Set<string>()
  let rootReady = false

  const shardPath = (hash: ContentHash) => path.join(root, hash.slice(0, 2))
  const filePath = (hash: ContentHash) => path.join(shardPath(hash), hash)

  /** Opens a file, which the caller has to close. Null if there is none. */
  async function openFile(hash: ContentHash) {
    const shard = shardPath(hash)
    if (!(await assertExistingShard(shard))) return null

    let handle
    try {
      handle = await open(
        filePath(hash),
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK
      )
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null
      if (errorCode(error) === "ELOOP") {
        throw new Error(`Refusing to follow symbolic link for file ${hash}`, {
          cause: error,
        })
      }
      throw new Error(`Failed to open file ${hash}`, { cause: error })
    }

    try {
      const stats = await handle.stat()
      if (!stats.isFile()) {
        throw new Error(`Stored file ${hash} is not a regular file`)
      }
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  return {
    async put(content: Uint8Array): Promise<ContentHash> {
      // Not copied, because it can be large and come eight times at once. So
      // the caller must not change it until this is done.
      const bytes = content as Bytes
      const hash = await hashBytes(bytes)
      const shard = shardPath(hash)
      const target = filePath(hash)

      if (!rootReady) {
        await ensureRootDirectory(root)
        rootReady = true
      }
      await ensureShardDirectory(shard)
      if (!syncedShards.has(shard)) {
        await fsyncDirectory(root)
        syncedShards.add(shard)
      }

      const tmp = path.join(shard, `.tmp-${hash}-${randomUUID()}`)
      try {
        await writeAtomicTempFile(tmp, bytes)
        await rename(tmp, target)
        await fsyncDirectory(shard)
      } catch (error) {
        await unlinkIfPresent(tmp)
        throw error
      }

      return hash
    },

    async get(rawHash: ContentHash): Promise<Bytes | null> {
      const hash = contentHashSchema.parse(rawHash)
      const handle = await openFile(hash)
      if (!handle) return null
      try {
        const bytes: Bytes = new Uint8Array(await handle.readFile())
        if ((await hashBytes(bytes)) !== hash) {
          throw new Error(`Stored file ${hash} is damaged`)
        }
        return bytes
      } finally {
        await handle.close()
      }
    },

    async read(rawHash: ContentHash): Promise<ReadableStream<Bytes> | null> {
      const handle = await openFile(contentHashSchema.parse(rawHash))
      if (!handle) return null
      return streamOf(
        async () => {
          const part: Bytes = new Uint8Array(PART_BYTES)
          const { bytesRead } = await handle.read(part, 0, PART_BYTES, null)
          return bytesRead ? part.subarray(0, bytesRead) : null
        },
        () => handle.close()
      )
    },

    async has(rawHash: ContentHash): Promise<boolean> {
      const hash = contentHashSchema.parse(rawHash)
      const shard = shardPath(hash)
      if (!(await assertExistingShard(shard))) return false

      try {
        const stats = await lstat(filePath(hash))
        if (stats.isSymbolicLink()) {
          throw new Error(`Refusing to follow symbolic link for file ${hash}`)
        }
        return stats.isFile()
      } catch (error) {
        if (errorCode(error) === "ENOENT") return false
        throw error
      }
    },

    async delete(rawHash: ContentHash): Promise<void> {
      const hash = contentHashSchema.parse(rawHash)
      const shard = shardPath(hash)
      if (!(await assertExistingShard(shard))) return

      const target = filePath(hash)
      await assertNotSymlink(target, hash)
      const removed = await unlinkIfPresent(target)
      if (removed) await fsyncDirectory(shard)
    },

    async *list(): AsyncGenerator<StoredBlob> {
      let rootDir
      try {
        rootDir = await opendir(root)
      } catch (error) {
        if (errorCode(error) === "ENOENT") return
        throw new Error("Failed to list file store", { cause: error })
      }

      for await (const shardEntry of rootDir) {
        if (shardEntry.isSymbolicLink() || !shardEntry.isDirectory()) continue
        if (!SHARD_PATTERN.test(shardEntry.name)) continue

        const shard = path.join(root, shardEntry.name)
        let shardDir
        try {
          shardDir = await opendir(shard)
        } catch (error) {
          if (errorCode(error) === "ENOENT") continue
          throw new Error(`Failed to list shard ${shardEntry.name}`, {
            cause: error,
          })
        }

        for await (const entry of shardDir) {
          if (entry.isSymbolicLink()) continue

          const entryPath = path.join(shard, entry.name)
          if (TMP_PATTERN.test(entry.name)) {
            await removeStaleTempFile(entryPath)
            continue
          }

          if (!entry.isFile()) continue
          if (!entry.name.startsWith(shardEntry.name)) continue
          const parsed = contentHashSchema.safeParse(entry.name)
          if (!parsed.success) continue

          let stats
          try {
            stats = await lstat(entryPath)
          } catch (error) {
            if (errorCode(error) === "ENOENT") continue
            throw error
          }

          yield {
            hash: parsed.data,
            size: stats.size,
            storedAt: Math.trunc(stats.mtimeMs),
          }
        }
      }
    },
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined
}

async function ensureRootDirectory(root: string): Promise<void> {
  const missing: string[] = []
  let current = root
  for (;;) {
    try {
      await lstat(current)
      break
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error
      const parent = path.dirname(current)
      if (parent === current) break
      missing.push(current)
      current = parent
    }
  }

  for (let i = missing.length - 1; i >= 0; i--) {
    const dir = missing[i]!
    try {
      await mkdir(dir, { mode: DIR_MODE })
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error
      continue
    }
    await fsyncDirectory(path.dirname(dir))
  }
}

async function ensureShardDirectory(shard: string): Promise<void> {
  try {
    await mkdir(shard, { mode: DIR_MODE })
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error
  }

  const stats = await lstat(shard)
  if (stats.isSymbolicLink()) {
    throw new Error("Refusing to follow symbolic link in file store")
  }
  if (!stats.isDirectory()) {
    throw new Error("File shard path is not a directory")
  }
}

async function assertExistingShard(shard: string): Promise<boolean> {
  try {
    const stats = await lstat(shard)
    if (stats.isSymbolicLink()) {
      throw new Error("Refusing to follow symbolic link in file store")
    }
    if (!stats.isDirectory()) {
      throw new Error("File shard path is not a directory")
    }
    return true
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false
    throw error
  }
}

async function assertNotSymlink(
  target: string,
  hash: ContentHash
): Promise<void> {
  try {
    const stats = await lstat(target)
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to follow symbolic link for file ${hash}`)
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return
    throw error
  }
}

async function writeAtomicTempFile(
  tmpPath: string,
  bytes: Uint8Array
): Promise<void> {
  const handle = await open(
    tmpPath,
    fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_EXCL |
      fsConstants.O_NOFOLLOW,
    FILE_MODE
  )
  try {
    await handle.writeFile(bytes)
    await handle.chmod(FILE_MODE)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function fsyncDirectory(dir: string): Promise<void> {
  const handle = await open(
    dir,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW
  )
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function unlinkIfPresent(target: string): Promise<boolean> {
  try {
    await unlink(target)
    return true
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false
    throw error
  }
}

async function removeStaleTempFile(target: string): Promise<void> {
  try {
    const stats = await lstat(target)
    if (stats.isSymbolicLink() || !stats.isFile()) return
    if (Date.now() - stats.mtimeMs > STALE_TMP_MS) {
      await unlinkIfPresent(target)
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return
    throw error
  }
}

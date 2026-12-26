import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import {
  mkdir,
  open as openFile,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
  type FileHandle,
} from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { Readable } from "node:stream"

/** One state of TeX Live's file. Its blocks are in a folder named `hash`. */
export interface TexliveVersion {
  hash: string
  totalSize: number
}

export type Log = (message: string, error?: unknown) => void

const HOUR_MS = 3_600_000
/** How much of the cache is left after making room. */
const FULL = 0.9
const VERSION_FILE = "version.json"

/**
 * Files on disk, without an index: their sizes and times are enough. Nothing
 * here throws. What can't be written is served all the same, only not kept.
 */
export function createFileCache(root: string, maxBytes: number, log: Log) {
  /** By key. A whole file's name ends in its size, to notice a cut one. */
  const wholeFiles = new Map<string, number>()
  /** Keys whose content was checked since the start. */
  const checked = new Set<string>()
  let totalBytes = 0
  let evicting: Promise<void> | null = null
  let lastLogMs = -Infinity

  const versionPath = join(root, VERSION_FILE)
  const wholePath = (key: string, size: number) => join(root, `${key}@${size}`)
  const remove = (path: string) => rm(path, { force: true }).catch(() => {})

  /** A crash leaves a temporary file, and never half a file under `path`. */
  async function write(path: string, data: Uint8Array | string) {
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      // Without `flush`, a power cut can leave the right length full of zeros.
      await writeFile(temporary, data, { flush: true })
      await rename(temporary, path)
      return true
    } catch (error) {
      await remove(temporary)
      if (Date.now() - lastLogMs >= HOUR_MS) {
        lastLogMs = Date.now()
        log("Could not keep a package", error)
      }
      return false
    }
  }

  async function store(path: string, data: Uint8Array) {
    // Making room for one that fills the cache would delete it, too.
    if (data.byteLength > maxBytes * FULL) return false
    if (!(await write(path, data))) return false
    totalBytes += data.byteLength
    await makeRoom()
    return true
  }

  function makeRoom(): Promise<void> {
    if (evicting) return evicting
    if (totalBytes <= maxBytes) return Promise.resolve()
    evicting = evictOldest()
    return evicting
  }

  async function evictOldest() {
    while (totalBytes > maxBytes) {
      // What is stored from here on adds itself, because the walk may miss it.
      // If the walk finds it too, it counts twice until the next walk.
      totalBytes = 0
      const files = await walk(root)
      files.sort((a, b) => a.mtimeMs - b.mtimeMs)
      let kept = sumOfSizes(files)
      for (const file of files) {
        if (kept <= maxBytes * FULL) break
        await remove(file.path)
        kept -= file.size
      }
      totalBytes += kept
    }
    // Here and not in a `finally()`, which would run a moment later: a file
    // stored in between would wait for an eviction that is already over.
    evicting = null
  }

  /** The size if the file has the expected one, and counts as just used. */
  async function use(path: string, size: number) {
    const info = await stat(path).catch(() => null)
    if (!info) return false
    if (info.size !== size) {
      await remove(path)
      return false
    }
    const now = new Date()
    if (now.getTime() - info.mtimeMs > HOUR_MS) {
      void utimes(path, now, now).catch(() => {})
    }
    return true
  }

  async function open() {
    const files = await walk(root)
    for (const { path, size } of files) {
      const name = relative(root, path).replaceAll(sep, "/")
      const [, key, length] = /^((?:typst-|object-).+)@(\d+)$/.exec(name) ?? []
      if (key && Number(length) === size) wholeFiles.set(key, size)
    }
    totalBytes += sumOfSizes(files)
    await makeRoom()
    return readVersion(versionPath)
  }

  return {
    /** Resolves to the last known version, when the cache can be used. */
    opened: open(),

    writeVersion: (version: TexliveVersion) =>
      write(versionPath, JSON.stringify(version)),

    /** `isChecked` if the hash of `data` is known to be right. */
    async storeWhole(key: string, data: Uint8Array, isChecked = false) {
      const size = data.byteLength
      if (!(await store(wholePath(key, size), data))) return
      wholeFiles.set(key, size)
      if (isChecked) checked.add(key)
    },

    /** `sha256` is checked if there is one. */
    async findWhole(key: string, sha256?: string) {
      const size = wholeFiles.get(key)
      if (size === undefined) return null
      const path = wholePath(key, size)
      if (!(await use(path, size))) return null
      if (sha256 && (await hashFile(path)) !== sha256) {
        await remove(path)
        return null
      }
      return { path, size }
    },

    /**
     * The same, but opened, so that it can be read even if it is deleted to make
     * room. Whoever gets it closes it. `sha256` is checked once per process.
     */
    async openWhole(key: string, sha256: string) {
      const size = wholeFiles.get(key)
      if (size === undefined) return null
      const path = wholePath(key, size)
      const file = await openFile(path).catch(() => null)
      if (!file) return null
      try {
        const isWhole =
          (await file.stat()).size === size &&
          (checked.has(key) || (await hashOf(readAll(file))) === sha256)
        if (isWhole) {
          checked.add(key)
          const now = new Date()
          // Those used last stay.
          await file.utimes(now, now).catch(() => {})
          return { file, size }
        }
        await remove(path)
      } catch {
        // Cannot be read, so it counts as missing.
      }
      await file.close()
      return null
    },

    storeBlock: (version: TexliveVersion, index: number, data: Uint8Array) =>
      store(join(root, blockKey(version, index)), data),

    hasBlock: (version: TexliveVersion, index: number) =>
      use(join(root, blockKey(version, index)), blockLength(version, index)),

    async readBlock(version: TexliveVersion, index: number) {
      const path = join(root, blockKey(version, index))
      const data = await readFile(path).catch(() => null)
      return data?.byteLength === blockLength(version, index) ? data : null
    },
  }
}

/** TeX Live's file is kept in blocks of this size, of which the last is shorter. */
export const BLOCK_SIZE = 2 ** 20

export const blockKey = (version: TexliveVersion, index: number) =>
  `texlive/${version.hash}/${index}.blk`

export const blockLength = (version: TexliveVersion, index: number) =>
  Math.min(BLOCK_SIZE, version.totalSize - index * BLOCK_SIZE)

/** The stream closes the file by itself: at the end, on errors, on `cancel()`. */
export const streamFile = (file: string | FileHandle) =>
  Readable.toWeb(
    typeof file === "string"
      ? createReadStream(file)
      : file.createReadStream({ start: 0 })
  ) as ReadableStream<Uint8Array>

/** From the start. The file stays open. */
export const readAll = (file: FileHandle) =>
  file.createReadStream({ start: 0, autoClose: false })

export function versionOf(
  totalSize: number,
  validator: string
): TexliveVersion {
  const hash = createHash("sha256").update(`${totalSize}\0${validator}`)
  return { hash: hash.digest("hex").slice(0, 16), totalSize }
}

interface CachedFile {
  path: string
  size: number
  mtimeMs: number
}

const sumOfSizes = (files: CachedFile[]) =>
  files.reduce((sum, file) => sum + file.size, 0)

/** All files that count. Deletes what crashes have left. */
async function walk(
  folder: string,
  files: CachedFile[] = []
): Promise<CachedFile[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      await walk(path, files)
      continue
    }
    if (!entry.isFile() || entry.name === VERSION_FILE) continue
    const info = await stat(path).catch(() => null)
    if (!info) continue
    if (!entry.name.endsWith(".tmp")) {
      files.push({ path, size: info.size, mtimeMs: info.mtimeMs })
    } else if (Date.now() - info.mtimeMs > HOUR_MS) {
      // A younger one may belong to another process with the same folder.
      await rm(path, { force: true }).catch(() => {})
    }
  }
  return files
}

async function readVersion(path: string): Promise<TexliveVersion | null> {
  try {
    const { hash, totalSize } = JSON.parse(
      await readFile(path, "utf8")
    ) as Partial<TexliveVersion>
    // It becomes a folder's name, so it is checked.
    if (!/^[a-f0-9]{16}$/.test(hash ?? "")) return null
    if (!Number.isSafeInteger(totalSize)) return null
    return { hash, totalSize } as TexliveVersion
  } catch {
    return null
  }
}

const hashFile = (path: string) =>
  hashOf(createReadStream(path)).catch(() => null)

async function hashOf(stream: Readable) {
  const hash = createHash("sha256")
  for await (const chunk of stream) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

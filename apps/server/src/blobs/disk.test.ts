import { execFileSync } from "node:child_process"
import type * as FsPromises from "node:fs/promises"
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, describe, expect, test, vi } from "vitest"

import type { BlobStore, ContentHash } from "@unitex/project-model"
import {
  blobStoreContract,
  type BlobStoreHarness,
} from "@unitex/project-model/contract"

const fsTrace: {
  events: string[]
  failNextRename: boolean
} = {
  events: [],
  failNextRename: false,
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    async open(
      filePath: Parameters<typeof actual.open>[0],
      ...rest: unknown[]
    ) {
      const handle = await (
        actual.open as (...args: unknown[]) => ReturnType<typeof actual.open>
      )(filePath, ...rest)
      const originalSync = handle.sync.bind(handle)
      handle.sync = async () => {
        fsTrace.events.push(`sync:${String(filePath)}`)
        return originalSync()
      }
      return handle
    },
    async rename(
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1]
    ) {
      fsTrace.events.push(`rename:${String(oldPath)}->${String(newPath)}`)
      if (fsTrace.failNextRename) {
        fsTrace.failNextRename = false
        throw new Error("simulated rename failure")
      }
      return actual.rename(oldPath, newPath)
    },
  }
})

const { createDiskBlobStore } = await import("./disk.ts")

const folders = new WeakMap<BlobStore, string>()

const harness: BlobStoreHarness = {
  async open() {
    const folder = await mkdtemp(path.join(tmpdir(), "unitex-disk-blobs-"))
    const store = createDiskBlobStore(folder)
    folders.set(store, folder)
    return store
  },
  async reopen(store) {
    return createDiskBlobStore(folders.get(store)!)
  },
  async damage(store, hash) {
    const folder = folders.get(store)!
    const target = path.join(folder, hash.slice(0, 2), hash)
    await writeFile(target, new Uint8Array([9, 9, 9]))
  },
  async dispose(store) {
    const folder = folders.get(store)
    if (folder) await rm(folder, { recursive: true, force: true })
  },
}

describe("disk blob store contract", () => {
  for (const { name, run } of blobStoreContract(harness)) {
    test(name, run)
  }
})

describe("disk blob store specifics", () => {
  afterEach(() => {
    fsTrace.events = []
    fsTrace.failNextRename = false
  })

  async function withTempStore(
    run: (store: BlobStore, folder: string) => Promise<void>
  ) {
    const folder = await mkdtemp(path.join(tmpdir(), "unitex-disk-blobs-"))
    try {
      await run(createDiskBlobStore(folder), folder)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  test("repairs a damaged file when the same content is put again", async () => {
    await withTempStore(async (store, folder) => {
      const content = new Uint8Array([1, 2, 3, 4])
      const hash = await store.put(content)
      const filePath = path.join(folder, hash.slice(0, 2), hash)
      await writeFile(filePath, new Uint8Array([0, 0, 0, 0]))

      await expect(store.get(hash)).rejects.toThrow(/damaged/i)

      await store.put(content)
      expect(Array.from((await store.get(hash))!)).toEqual([1, 2, 3, 4])
    })
  })

  test("handles concurrent writers and readers returning exact content", async () => {
    await withTempStore(async (store) => {
      const payload = Uint8Array.from({ length: 64_000 }, (_, i) => i % 251)
      const hash = await store.put(payload)

      await Promise.all([
        ...Array.from({ length: 8 }, () => store.put(payload)),
        ...Array.from({ length: 8 }, async () => {
          const read = await store.get(hash)
          expect(read).toEqual(payload)
        }),
      ])
    })
  })

  test("fsyncs created parents, root, temp file before rename, and shard after rename", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "unitex-disk-sync-"))
    try {
      const parent = path.join(base, "nested")
      const root = path.join(parent, "blobs")
      const store = createDiskBlobStore(root)

      fsTrace.events = []
      const hash = await store.put(new Uint8Array([1, 2, 3]))
      const shard = path.join(root, hash.slice(0, 2))
      const target = path.join(shard, hash)

      const baseSync = fsTrace.events.indexOf(`sync:${base}`)
      const parentSync = fsTrace.events.indexOf(`sync:${parent}`)
      const rootSync = fsTrace.events.indexOf(`sync:${root}`)
      const tmpSync = fsTrace.events.findIndex((e) =>
        e.startsWith(`sync:${path.join(shard, ".tmp-")}`)
      )
      const renameIdx = fsTrace.events.findIndex(
        (e) => e.startsWith("rename:") && e.endsWith(`->${target}`)
      )
      const shardSync = fsTrace.events.indexOf(`sync:${shard}`)

      expect(baseSync).toBeGreaterThanOrEqual(0)
      expect(parentSync).toBeGreaterThan(baseSync)
      expect(rootSync).toBeGreaterThan(parentSync)
      expect(tmpSync).toBeGreaterThanOrEqual(0)
      expect(renameIdx).toBeGreaterThan(tmpSync)
      expect(shardSync).toBeGreaterThan(renameIdx)

      // A new store instance must also sync root on its first put into an existing shard.
      const reopened = createDiskBlobStore(root)
      fsTrace.events = []
      await reopened.put(new Uint8Array([1, 2, 3]))
      expect(fsTrace.events).toContain(`sync:${root}`)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  test("removes the temporary file when rename fails", async () => {
    await withTempStore(async (store, folder) => {
      const hash = await store.put(new Uint8Array([5]))
      const shard = path.join(folder, hash.slice(0, 2))

      fsTrace.failNextRename = true
      await expect(store.put(new Uint8Array([5]))).rejects.toThrow(
        "simulated rename failure"
      )

      const remaining = await readdir(shard)
      expect(remaining.filter((name) => name.startsWith(".tmp-"))).toEqual([])
    })
  })

  test("sets mode 0700 on shard folders and 0600 on files", async () => {
    await withTempStore(async (store, folder) => {
      const hash = await store.put(new Uint8Array([42]))
      const shardStat = await stat(path.join(folder, hash.slice(0, 2)))
      const fileStat = await stat(path.join(folder, hash.slice(0, 2), hash))
      expect(shardStat.mode & 0o777).toBe(0o700)
      expect(fileStat.mode & 0o777).toBe(0o600)
    })
  })

  test("refuses symbolic links on reads and shard puts, replaces a file link on put, and skips links in list", async () => {
    await withTempStore(async (store, folder) => {
      const content = new Uint8Array([7, 8, 9])
      const hash = await store.put(content)
      const outside = path.join(folder, "outside.bin")
      await writeFile(outside, content)

      const blobFile = path.join(folder, hash.slice(0, 2), hash)
      await rm(blobFile)
      await symlink(outside, blobFile)

      const fakeShardDir = path.join(folder, "outside-shard")
      await mkdir(fakeShardDir)
      const ffHash = "f".repeat(64) as ContentHash
      await writeFile(path.join(fakeShardDir, ffHash), new Uint8Array([1]))
      await symlink(fakeShardDir, path.join(folder, "ff"))

      // Both symlinks exist before list() runs.
      const listed: ContentHash[] = []
      for await (const item of store.list()) listed.push(item.hash)
      expect(listed).toEqual([])

      await expect(store.get(hash)).rejects.toThrow(/symbolic link/i)
      await expect(store.has(hash)).rejects.toThrow(/symbolic link/i)
      await expect(store.delete(hash)).rejects.toThrow(/symbolic link/i)

      await expect(store.get(ffHash)).rejects.toThrow(/symbolic link/i)
      await expect(store.has(ffHash)).rejects.toThrow(/symbolic link/i)

      // Putting into a shard that is a symlink must fail.
      const badShardContent = new Uint8Array([1, 2, 3, 4, 5])
      const badShardHash = await store.put(badShardContent)
      const badShardPath = path.join(folder, badShardHash.slice(0, 2))
      await rm(badShardPath, { recursive: true, force: true })
      await symlink(fakeShardDir, badShardPath)
      await expect(store.put(badShardContent)).rejects.toThrow(/symbolic link/i)
      expect(await readdir(fakeShardDir)).toEqual([ffHash])

      // Putting over a symlink at the file target replaces it safely via rename.
      await store.put(content)
      expect(Array.from((await store.get(hash))!)).toEqual([7, 8, 9])
    })
  })

  test("does not hang on a named pipe at the file path", async () => {
    await withTempStore(async (store, folder) => {
      const hash = "a".repeat(64) as ContentHash
      const shard = path.join(folder, "aa")
      await mkdir(shard, { mode: 0o700 })
      execFileSync("mkfifo", [path.join(shard, hash)])

      await expect(store.get(hash)).rejects.toThrow(/regular file/i)
    })
  })

  test("rejects invalid hashes before touching the filesystem", async () => {
    await withTempStore(async (store) => {
      const invalid = [
        "../../etc/passwd",
        "not-a-hash",
        "A".repeat(64),
        "0".repeat(63),
      ] as ContentHash[]

      for (const bad of invalid) {
        await expect(store.get(bad)).rejects.toThrow()
        await expect(store.has(bad)).rejects.toThrow()
        await expect(store.delete(bad)).rejects.toThrow()
      }
    })
  })

  test("list skips wrong-shard and unrelated files and removes only stale matching temp files", async () => {
    await withTempStore(async (store, folder) => {
      const hash = await store.put(new Uint8Array([1, 2]))
      const shard = path.join(folder, hash.slice(0, 2))
      const uuid = "00000000-0000-4000-8000-000000000001"

      const freshTmp = path.join(shard, `.tmp-${hash}-${uuid}`)
      const staleTmp = path.join(
        shard,
        `.tmp-${hash}-00000000-0000-4000-8000-000000000002`
      )
      const foreignTmp = path.join(shard, ".tmp-not-ours")
      const wrongShardHash = `${hash.startsWith("00") ? "11" : "00"}${"a".repeat(62)}`
      const wrongShardFile = path.join(shard, wrongShardHash)

      await writeFile(freshTmp, new Uint8Array([1]))
      await writeFile(staleTmp, new Uint8Array([1]))
      await writeFile(foreignTmp, new Uint8Array([1]))
      await writeFile(wrongShardFile, new Uint8Array([1]))

      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
      await utimes(staleTmp, twoHoursAgo, twoHoursAgo)
      await utimes(foreignTmp, twoHoursAgo, twoHoursAgo)

      const hashes: ContentHash[] = []
      for await (const item of store.list()) hashes.push(item.hash)
      expect(hashes).toEqual([hash])

      const remaining = await readdir(shard)
      expect(remaining).toContain(hash)
      expect(remaining).toContain(path.basename(freshTmp))
      expect(remaining).toContain(".tmp-not-ours")
      expect(remaining).toContain(wrongShardHash)
      expect(remaining).not.toContain(path.basename(staleTmp))
    })
  })
})

import { describe, expect, test } from "vitest"

import type {
  BlobStore,
  ContentHash,
  ProjectId,
  StoredBlob,
} from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"

import { deleteUnusedBlobs } from "./clean-up.ts"
import type { FileStore, FileStores, StoredFile } from "./file-store.ts"

const project = crypto.randomUUID() as ProjectId
/** All files are of one project. */
const only = (store: BlobStore): FileStores => ({
  of: () => store as FileStore,
  async *list() {
    for await (const file of store.list()) yield { ...file, project }
  },
})
const passthrough = async (
  _file: StoredFile,
  work: (lock: string) => Promise<void>
) => {
  await work("lock")
}

describe("deleteUnusedBlobs", () => {
  test("deletes only unused files older than olderThan inside exclusively", async () => {
    const store = new MemoryBlobStore()
    const oldUnused = await store.put(new Uint8Array([1]))
    const oldUsed = await store.put(new Uint8Array([2]))
    const freshUnused = await store.put(new Uint8Array([3]))

    const cutoff = 1_700_000_000_000
    store.stored.get(oldUnused)!.storedAt = cutoff - 1_000
    store.stored.get(oldUsed)!.storedAt = cutoff - 500
    store.stored.get(freshUnused)!.storedAt = cutoff + 1_000

    const events: string[] = []
    const originalDelete = store.delete.bind(store)
    store.delete = async (hash) => {
      events.push(`delete:${hash}`)
      await originalDelete(hash)
    }

    const result = await deleteUnusedBlobs(only(store), {
      olderThan: cutoff,
      async exclusively({ hash }, work) {
        events.push(`lock:${hash}`)
        await work("lock")
        events.push(`unlock:${hash}`)
      },
      async isUsed({ hash }, lock) {
        expect(lock).toBe("lock")
        events.push(`isUsed:${hash}`)
        return hash === oldUsed
      },
    })

    expect(result).toEqual({ deleted: 1, kept: 2 })
    expect(await store.has(oldUnused)).toBe(false)
    expect(await store.has(oldUsed)).toBe(true)
    expect(await store.has(freshUnused)).toBe(true)
    expect(events).toEqual([
      `lock:${oldUnused}`,
      `isUsed:${oldUnused}`,
      `delete:${oldUnused}`,
      `unlock:${oldUnused}`,
      `lock:${oldUsed}`,
      `isUsed:${oldUsed}`,
      `unlock:${oldUsed}`,
    ])
  })

  test("keeps files stored at olderThan and rejects non-finite olderThan", async () => {
    const store = new MemoryBlobStore()
    const exact = await store.put(new Uint8Array([9]))
    const cutoff = 1_700_000_000_000
    store.stored.get(exact)!.storedAt = cutoff

    const result = await deleteUnusedBlobs(only(store), {
      olderThan: cutoff,
      exclusively: passthrough,
      async isUsed() {
        return false
      },
    })

    expect(result).toEqual({ deleted: 0, kept: 1 })
    expect(await store.has(exact)).toBe(true)

    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      await expect(
        deleteUnusedBlobs(only(store), {
          olderThan: bad,
          exclusively: passthrough,
          async isUsed() {
            return false
          },
        })
      ).rejects.toThrow()
    }
  })

  test("checks lazily without collecting the whole listing first", async () => {
    const hash1 = "1".repeat(64) as ContentHash
    const hash2 = "2".repeat(64) as ContentHash
    const order: string[] = []

    const store: BlobStore = {
      async put() {
        throw new Error("unused")
      },
      async get() {
        return null
      },
      async has() {
        return false
      },
      async delete(hash) {
        order.push(`delete:${hash.slice(0, 1)}`)
      },
      async *list(): AsyncGenerator<StoredBlob> {
        order.push("yield:1")
        yield { hash: hash1, size: 1, storedAt: 100 }
        order.push("yield:2")
        yield { hash: hash2, size: 1, storedAt: 100 }
      },
    }

    await deleteUnusedBlobs(only(store), {
      olderThan: 1_000,
      exclusively: passthrough,
      async isUsed({ hash }) {
        order.push(`isUsed:${hash.slice(0, 1)}`)
        return false
      },
    })

    expect(order).toEqual([
      "yield:1",
      "isUsed:1",
      "delete:1",
      "yield:2",
      "isUsed:2",
      "delete:2",
    ])
  })

  test("stops immediately and deletes nothing more if isUsed rejects", async () => {
    const store = new MemoryBlobStore()
    const first = await store.put(new Uint8Array([1]))
    const second = await store.put(new Uint8Array([2]))
    const third = await store.put(new Uint8Array([3]))

    const cutoff = 1_700_000_000_000
    for (const hash of [first, second, third]) {
      store.stored.get(hash)!.storedAt = cutoff - 1_000
    }

    await expect(
      deleteUnusedBlobs(only(store), {
        olderThan: cutoff,
        exclusively: passthrough,
        async isUsed({ hash }) {
          if (hash === second) throw new Error("database unavailable")
          return false
        },
      })
    ).rejects.toThrow("database unavailable")

    expect(await store.has(first)).toBe(false)
    expect(await store.has(second)).toBe(true)
    expect(await store.has(third)).toBe(true)
  })
})

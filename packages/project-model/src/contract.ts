import { expect } from "vitest"

import type { ContentHash } from "./bytes.ts"
import { hashContent } from "./bytes.ts"
import type { ProjectId, VersionId } from "./ids.ts"
import type {
  BlobStore,
  DocumentStore,
  ProjectList,
  ProjectRecord,
  SavedVersion,
  StoredBlob,
} from "./storage.ts"

/**
 * One behaviour that every implementation of an interface has. A contract is a
 * plain list, so that a test can also run it against a broken implementation
 * and see which cases fail. In a `*.test.ts` file:
 *
 * ```ts
 * describe("SQLite documents", () => {
 *   for (const { name, run } of documentStoreContract(harness)) test(name, run)
 * })
 * ```
 */
export interface ContractCase {
  name: string
  /** Rejects if the implementation breaks the contract. */
  run(): Promise<void>
}

/** How a contract gets at an adapter. Each case opens its own store. */
export interface StoreHarness<Store> {
  /** A new, empty store that shares nothing with earlier ones. */
  open(): Promise<Store>
  /**
   * Opens the same data again, as after a restart. Do not shut the first store
   * down cleanly if a crash would not. In-memory adapters return the same store.
   */
  reopen(store: Store): Promise<Store>
  /** Cleans up after a case, whether or not it passed. */
  dispose?(store: Store): Promise<void>
}

export interface BlobStoreHarness extends StoreHarness<BlobStore> {
  /** Changes a stored file behind the store's back. */
  damage(store: BlobStore, hash: ContentHash): Promise<void>
  /** The smallest difference `storedAt` shows. S3 counts whole seconds. */
  clockStepMs?: number
}

const projectA = "00000000-0000-4000-8000-00000000000a" as ProjectId
const projectB = "00000000-0000-4000-8000-00000000000b" as ProjectId
const version1 = "00000000-0000-4000-8000-000000000001" as VersionId
const version2 = "00000000-0000-4000-8000-000000000002" as VersionId

const bytes = (...values: number[]) => new Uint8Array(values)
/** Compares content only: adapters may return a Node `Buffer`. */
const plain = (value: Uint8Array | null) => value && Array.from(value)

function casesFor<Store>(
  harness: StoreHarness<Store>,
  cases: Record<string, (store: Store) => Promise<void>>
): ContractCase[] {
  return Object.entries(cases).map(([name, check]) => ({
    name,
    async run() {
      const store = await harness.open()
      try {
        await check(store)
      } finally {
        await harness.dispose?.(store)
      }
    },
  }))
}

export function projectListContract(
  harness: StoreHarness<ProjectList>
): ContractCase[] {
  const record = (id: ProjectId, name: string): ProjectRecord => ({
    id,
    name,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_001,
  })

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      expect(await store.list()).toEqual([])
      expect(await store.get(projectA)).toBeNull()
      await store.delete(projectA)
    },

    "keeps every field, also after a restart": async (store) => {
      const a = record(projectA, "Thèse 论文 'quoted' 🙂")
      const b = record(projectB, "b")
      await store.put(a)
      await store.put(b)
      for (const list of [store, await harness.reopen(store)]) {
        expect(await list.get(projectA)).toEqual(a)
        const all = await list.list()
        expect(all.sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual([a, b])
      }
    },

    "replaces a record with the same ID": async (store) => {
      await store.put(record(projectA, "old"))
      const renamed = {
        ...record(projectA, "new"),
        updatedAt: 1_800_000_000_000,
      }
      await store.put(renamed)
      expect(await store.list()).toEqual([renamed])
    },

    "deletes only the named project": async (store) => {
      await store.put(record(projectA, "a"))
      await store.put(record(projectB, "b"))
      await store.delete(projectA)
      expect(await store.get(projectA)).toBeNull()
      expect(await store.list()).toEqual([record(projectB, "b")])
    },

    "keeps its own copy of a record": async (store) => {
      const mine = record(projectA, "original")
      await store.put(mine)
      mine.name = "changed after put"
      const read = (await store.get(projectA))!
      expect(read.name).toBe("original")
      read.name = "changed after get"
      expect((await store.get(projectA))!.name).toBe("original")
    },
  })
}

export function documentStoreContract(
  harness: StoreHarness<DocumentStore>
): ContractCase[] {
  const updates = async (store: DocumentStore, project = projectA) =>
    (await store.load(project)).updates.map(plain)
  const version = (
    id: VersionId,
    createdAt: number,
    name: string | null = null
  ): SavedVersion => ({ id, createdAt, name })

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      expect(await store.load(projectA)).toEqual({ updates: [], cursor: 0 })
      expect(await store.listVersions(projectA)).toEqual([])
      expect(await store.loadVersion(projectA, version1)).toBeNull()
      await store.delete(projectA)
      await store.deleteVersion(projectA, version1)
    },

    "returns updates in order, also after a restart": async (store) => {
      // More than ten, so that numbers sorted as text would show.
      const all = Array.from({ length: 12 }, (_, i) => [i, 0, 255])
      for (const update of all) await store.append(projectA, bytes(...update))
      expect(await updates(store)).toEqual(all)
      expect(await updates(await harness.reopen(store))).toEqual(all)
    },

    "keeps updates that arrive together": async (store) => {
      const values = Array.from({ length: 20 }, (_, i) => i)
      await Promise.all(values.map((i) => store.append(projectA, bytes(i))))
      const stored = (await updates(store)).map((update) => update![0]!)
      expect(stored.sort((a, b) => a - b)).toEqual(values)
    },

    "keeps projects apart": async (store) => {
      await store.append(projectA, bytes(1))
      await store.append(projectB, bytes(2))
      await store.saveVersion(projectA, version(version1, 1), bytes(3))
      expect(await updates(store, projectB)).toEqual([[2]])
      expect(await store.listVersions(projectB)).toEqual([])
      expect(await store.loadVersion(projectB, version1)).toBeNull()

      const { cursor } = await store.load(projectA)
      await store.compact(projectB, cursor, bytes(9))
      expect(await updates(store, projectB)).toEqual([[2]])

      await store.delete(projectA)
      expect(await updates(store, projectB)).toEqual([[2]])
    },

    "raises the cursor with every update": async (store) => {
      await store.append(projectA, bytes(1))
      const first = (await store.load(projectA)).cursor
      await store.append(projectA, bytes(2))
      const second = (await store.load(projectA)).cursor
      expect(first).toBeGreaterThan(0)
      expect(second).toBeGreaterThan(first)
    },

    "compacts what was loaded and keeps later updates": async (store) => {
      await store.append(projectA, bytes(1))
      await store.append(projectA, bytes(2))
      const { cursor } = await store.load(projectA)
      await store.append(projectA, bytes(3))
      await store.compact(projectA, cursor, bytes(1, 2))
      expect(await updates(store)).toEqual([[1, 2], [3]])
      expect(await updates(await harness.reopen(store))).toEqual([[1, 2], [3]])
    },

    "ignores a compaction that lost a race": async (store) => {
      await store.append(projectA, bytes(1))
      const early = (await store.load(projectA)).cursor
      await store.append(projectA, bytes(2))
      const late = (await store.load(projectA)).cursor
      await store.compact(projectA, late, bytes(1, 2))
      await store.compact(projectA, early, bytes(1))
      expect(await updates(store)).toEqual([[1, 2]])
      expect((await store.load(projectA)).cursor).toBe(late)
    },

    "does not bring a deleted document back": async (store) => {
      await store.append(projectA, bytes(1))
      const { cursor } = await store.load(projectA)
      await store.saveVersion(projectA, version(version1, 1), bytes(2))
      await store.delete(projectA)
      await store.compact(projectA, cursor, bytes(1))
      for (const opened of [store, await harness.reopen(store)]) {
        expect(await updates(opened)).toEqual([])
        expect(await opened.listVersions(projectA)).toEqual([])
        expect(await opened.loadVersion(projectA, version1)).toBeNull()
      }
    },

    "never uses a number twice": async (store) => {
      await store.append(projectA, bytes(1))
      const { cursor } = await store.load(projectA)
      await store.delete(projectA)
      const opened = await harness.reopen(store)
      await opened.append(projectA, bytes(2))
      expect((await opened.load(projectA)).cursor).toBeGreaterThan(cursor)
    },

    "keeps versions, newest first": async (store) => {
      await store.saveVersion(projectA, version(version1, 1000), bytes(1))
      await store.saveVersion(projectA, version(version2, 2000), bytes(2))
      for (const opened of [store, await harness.reopen(store)]) {
        expect(await opened.listVersions(projectA)).toEqual([
          version(version2, 2000),
          version(version1, 1000),
        ])
        expect(plain(await opened.loadVersion(projectA, version1))).toEqual([1])
      }
    },

    "renames and deletes a version": async (store) => {
      await store.saveVersion(projectA, version(version1, 1000), bytes(1))
      await store.saveVersion(projectA, version(version2, 2000), bytes(2))
      const named = version(version1, 1000, "Submitted")
      await store.saveVersion(projectA, named, bytes(1))
      await store.deleteVersion(projectA, version2)
      expect(await store.listVersions(projectA)).toEqual([named])
      expect(await store.loadVersion(projectA, version2)).toBeNull()
    },

    "keeps versions out of updates": async (store) => {
      await store.append(projectA, bytes(1))
      await store.saveVersion(projectA, version(version1, 1), bytes(9))
      const { cursor } = await store.load(projectA)
      await store.compact(projectA, cursor, bytes(1))
      expect(await updates(store)).toEqual([[1]])
      expect(plain(await store.loadVersion(projectA, version1))).toEqual([9])
    },

    "keeps its own copy of bytes": async (store) => {
      const mine = bytes(1, 2)
      await store.append(projectA, mine)
      await store.saveVersion(projectA, version(version1, 1), mine)
      mine.fill(9)
      expect(await updates(store)).toEqual([[1, 2]])
      ;(await store.load(projectA)).updates[0]!.fill(9)
      expect(await updates(store)).toEqual([[1, 2]])
      expect(plain(await store.loadVersion(projectA, version1))).toEqual([1, 2])
    },
  })
}

export function blobStoreContract(harness: BlobStoreHarness): ContractCase[] {
  const listed = async (store: BlobStore) => {
    const blobs: StoredBlob[] = []
    for await (const blob of store.list()) blobs.push(blob)
    return blobs
  }

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      const hash = await hashContent(bytes(1))
      expect(await store.get(hash)).toBeNull()
      expect(await store.has(hash)).toBe(false)
      expect(await listed(store)).toEqual([])
      await store.delete(hash)
    },

    "names content by its SHA-256": async (store) => {
      // "abc", from the SHA-256 standard.
      expect(await store.put(bytes(97, 98, 99))).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      )
    },

    "returns every byte, also after a restart": async (store) => {
      const content = Uint8Array.from({ length: 70_000 }, (_, i) => i * 7)
      const hash = await store.put(content)
      const empty = await store.put(bytes())
      for (const opened of [store, await harness.reopen(store)]) {
        // Compares hashes, because a diff of 70,000 numbers helps nobody.
        expect(await hashContent((await opened.get(hash))!)).toBe(hash)
        expect(await opened.has(hash)).toBe(true)
        expect(plain(await opened.get(empty))).toEqual([])
      }
    },

    "keeps one copy of equal content": async (store) => {
      await Promise.all([store.put(bytes(1, 2)), store.put(bytes(1, 2))])
      await store.put(bytes(1, 2))
      const blobs = await listed(store)
      expect(blobs.map((blob) => blob.size)).toEqual([2])
    },

    "lists every file": async (store) => {
      const hashes = [
        await store.put(bytes(1)),
        await store.put(bytes(1, 2)),
        await store.put(bytes(1, 2, 3)),
      ]
      const blobs = await listed(store)
      expect(blobs.map((blob) => blob.hash).sort()).toEqual(hashes.sort())
      expect(blobs.map((blob) => blob.size).sort()).toEqual([1, 2, 3])
    },

    "renews the time when content is stored again": async (store) => {
      await store.put(bytes(1))
      const [before] = await listed(store)
      const wait = 2 * (harness.clockStepMs ?? 5)
      await new Promise<void>((resolve) => setTimeout(resolve, wait))
      await store.put(bytes(1))
      const [after] = await listed(store)
      expect(after!.storedAt).toBeGreaterThan(before!.storedAt)
      // Catches seconds passed off as milliseconds, not a slow clock.
      const drift = Math.abs(after!.storedAt - Date.now())
      expect(drift).toBeLessThan(24 * 60 * 60 * 1000)
    },

    "deletes only the named file": async (store) => {
      const gone = await store.put(bytes(1))
      const kept = await store.put(bytes(2))
      await store.delete(gone)
      expect(await store.has(gone)).toBe(false)
      expect(await store.get(gone)).toBeNull()
      expect(plain(await store.get(kept))).toEqual([2])
    },

    "refuses to return a damaged file": async (store) => {
      const hash = await store.put(bytes(1, 2, 3))
      await harness.damage(store, hash)
      await expect(store.get(hash)).rejects.toThrow()
    },

    "keeps its own copy of content": async (store) => {
      const mine = bytes(1, 2)
      const hash = await store.put(mine)
      mine.fill(9)
      const read = (await store.get(hash))!
      expect(plain(read)).toEqual([1, 2])
      read.fill(9)
      expect(plain(await store.get(hash))).toEqual([1, 2])
    },
  })
}

// Neither DOM nor Node types here. Both provide this.
declare function setTimeout(callback: () => void, ms: number): unknown

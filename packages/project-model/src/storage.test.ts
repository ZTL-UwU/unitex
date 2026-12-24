import { describe, expect, test } from "vitest"

import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
  type ContractCase,
  type StoreHarness,
} from "./contract.ts"
import type { Bytes, ContentHash } from "./bytes.ts"
import type { ProjectId } from "./ids.ts"
import {
  MemoryBlobStore,
  MemoryDocumentStore,
  MemoryProjectList,
} from "./memory.ts"
import type { BlobStore, ProjectRecord, SavedVersion } from "./storage.ts"

function harness<Store>(Adapter: new () => Store): StoreHarness<Store> {
  return { open: async () => new Adapter(), reopen: async (store) => store }
}

function blobHarness(Adapter: new () => MemoryBlobStore) {
  return {
    ...harness<BlobStore>(Adapter),
    async damage(store: BlobStore, hash: ContentHash) {
      ;(store as MemoryBlobStore).stored.get(hash)!.bytes[0]! ^= 1
    },
  }
}

describe.each([
  ["project list", projectListContract(harness(MemoryProjectList))],
  ["documents", documentStoreContract(harness(MemoryDocumentStore))],
  ["blobs", blobStoreContract(blobHarness(MemoryBlobStore))],
])("memory %s", (_, cases) => {
  for (const { name, run } of cases) test(name, run)
})

/** The names of the cases that an implementation fails. */
async function failures(cases: ContractCase[]): Promise<string[]> {
  const failed: string[] = []
  for (const { name, run } of cases) {
    await run().catch(() => failed.push(name))
  }
  return failed
}

describe("broken adapters fail", () => {
  test("a project list that adds instead of replacing", async () => {
    class Broken extends MemoryProjectList {
      private readonly extra: ProjectRecord[] = []
      override async put(record: ProjectRecord) {
        this.extra.push({ ...record })
        await super.put(record)
      }
      override async list() {
        return [...this.extra]
      }
    }
    const failed = await failures(projectListContract(harness(Broken)))
    expect(failed).toContain("replaces a record with the same ID")
  })

  test("documents that forget on restart", async () => {
    const cases = documentStoreContract({
      open: async () => new MemoryDocumentStore(),
      reopen: async () => new MemoryDocumentStore(),
    })
    expect(await failures(cases)).toEqual([
      "returns updates in order, also after a restart",
      "compacts what was loaded and keeps later updates",
      "never uses a number twice",
      "keeps versions, newest first",
    ])
  })

  test("a compaction that drops later updates", async () => {
    class Broken extends MemoryDocumentStore {
      override async compact(project: ProjectId, _: number, state: Uint8Array) {
        const { cursor } = await this.load(project)
        await super.compact(project, cursor, state)
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "keeps projects apart",
      "compacts what was loaded and keeps later updates",
      "ignores a compaction that lost a race",
    ])
  })

  test("a compaction that recreates a deleted document", async () => {
    class Broken extends MemoryDocumentStore {
      override async compact(
        project: ProjectId,
        cursor: number,
        state: Uint8Array
      ) {
        if ((await this.load(project)).cursor === 0) {
          await this.append(project, state)
        } else await super.compact(project, cursor, state)
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "does not bring a deleted document back",
    ])
  })

  test("documents that lose one of two simultaneous updates", async () => {
    class Broken extends MemoryDocumentStore {
      private saved = new Map<ProjectId, Bytes[]>()
      override async append(project: ProjectId, update: Uint8Array) {
        const before = this.saved.get(project) ?? []
        await Promise.resolve()
        this.saved.set(project, [...before, new Uint8Array(update)])
      }
      override async load(project: ProjectId) {
        const updates = this.saved.get(project) ?? []
        return { updates, cursor: updates.length }
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toContain(
      "keeps updates that arrive together"
    )
  })

  test("versions in the order they were saved", async () => {
    class Broken extends MemoryDocumentStore {
      override async listVersions(project: ProjectId): Promise<SavedVersion[]> {
        return (await super.listVersions(project)).reverse()
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "keeps versions, newest first",
    ])
  })

  test("blobs that hand out their own memory and skip the hash check", async () => {
    class Broken extends MemoryBlobStore {
      override async get(hash: ContentHash) {
        return this.stored.get(hash)?.bytes ?? null
      }
    }
    expect(await failures(blobStoreContract(blobHarness(Broken)))).toEqual([
      "refuses to return a damaged file",
      "keeps its own copy of content",
    ])
  })

  test("blobs that ignore content they already have", async () => {
    class Broken extends MemoryBlobStore {
      override async put(content: Uint8Array) {
        const before = new Map(this.stored)
        const hash = await super.put(content)
        const old = before.get(hash)
        if (old) this.stored.set(hash, old)
        return hash
      }
    }
    expect(await failures(blobStoreContract(blobHarness(Broken)))).toEqual([
      "renews the time when content is stored again",
    ])
  })
})

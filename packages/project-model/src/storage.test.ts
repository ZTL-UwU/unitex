import { describe, expect, test } from "vitest"

import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
  TEST_HISTORY_BYTES,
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
import type { BlobStore, ProjectRecord } from "./storage.ts"

function harness<Store>(Adapter: new () => Store): StoreHarness<Store> {
  return { open: async () => new Adapter(), reopen: async (store) => store }
}

/** Gets histories that are soon too large. */
class SmallDocumentStore extends MemoryDocumentStore {
  constructor() {
    super({ maxHistoryBytes: TEST_HISTORY_BYTES })
  }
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
  ["documents", documentStoreContract(harness(SmallDocumentStore))],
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

// Many cases wait in vain here.
describe("broken adapters fail", { timeout: 30_000 }, () => {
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
      open: async () => new SmallDocumentStore(),
      reopen: async () => new SmallDocumentStore(),
    })
    expect(await failures(cases)).toEqual([
      "returns updates in order, also after a restart",
      "compacts what was loaded and keeps later updates",
      "never uses a number twice",
      "says what was written when, also after compacting and a restart",
      "keeps named moments exact",
      "renames and deletes named versions",
      "deletes the history with its document only",
      "folds the oldest half of a large history",
    ])
  })

  test("a compaction that drops later updates", async () => {
    class Broken extends SmallDocumentStore {
      override async compact(
        project: ProjectId,
        _: number,
        state: Uint8Array,
        keep: "history" | "nothing"
      ) {
        const { cursor } = await this.load(project)
        await super.compact(project, cursor, state, keep)
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "keeps projects apart",
      "compacts what was loaded and keeps later updates",
      "ignores a compaction that lost a race",
    ])
  })

  test("a compaction that recreates a deleted document", async () => {
    class Broken extends SmallDocumentStore {
      override async compact(
        project: ProjectId,
        cursor: number,
        state: Uint8Array,
        keep: "history" | "nothing"
      ) {
        if ((await this.load(project)).cursor === 0) {
          await this.append(project, state)
        } else await super.compact(project, cursor, state, keep)
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "does not bring a deleted document back",
    ])
  })

  test("a compaction that keeps no history", async () => {
    class Broken extends SmallDocumentStore {
      override async compact(
        project: ProjectId,
        cursor: number,
        state: Uint8Array
      ) {
        await super.compact(project, cursor, state, "nothing")
      }
    }
    expect(await failures(documentStoreContract(harness(Broken)))).toEqual([
      "says what was written when, also after compacting and a restart",
      "goes on with the last window for ten minutes",
      "never takes the merged state for something new",
      "gives only what came after a moment",
      "keeps named moments exact",
      "names the end of a merged window",
      "does not go on with content from before the history",
      "does not go on with a part that was folded",
      "keeps what a compaction cannot read",
      "does not fold what would hardly get smaller",
      "forgets a vain attempt when the history is folded",
      "folds the oldest half of a large history",
    ])
  })

  test("documents that lose one of two simultaneous updates", async () => {
    class Broken extends SmallDocumentStore {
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

import { storageProblemOf } from "@unitex/app-ui"
import type {
  ProjectId,
  ProjectStorage,
  VersionId,
} from "@unitex/project-model"
import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
  TEST_HISTORY_BYTES,
  textsOf,
  type StoreHarness,
} from "@unitex/project-model/contract"
import { describe, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openCopyStorage, openIndexedDbStorage } from "../src/indexeddb.ts"

function harness<K extends keyof ProjectStorage>(
  key: K
): StoreHarness<ProjectStorage[K]> & {
  nameOf: (store: ProjectStorage[K]) => string
} {
  const names = new Map<ProjectStorage[K], string>()
  const open = (name: string) => {
    const store = openIndexedDbStorage(name, {
      maxHistoryBytes: TEST_HISTORY_BYTES,
    })[key]
    names.set(store, name)
    return store
  }
  return {
    open: async () => open(`contract-${crypto.randomUUID()}`),
    reopen: async (store) => open(names.get(store)!),
    // The stores let go of it when they are told that it is to be deleted.
    dispose: async (store) => void indexedDB.deleteDatabase(names.get(store)!),
    nameOf: (store) => names.get(store)!,
  }
}

const blobs = harness("blobs")
/** Behind the store's back. */
function change(name: string, edit: (transaction: IDBTransaction) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onerror = () => reject(request.error!)
    request.onsuccess = () => {
      const transaction = request.result.transaction("blobs", "readwrite")
      edit(transaction)
      transaction.oncomplete = () => {
        request.result.close()
        resolve()
      }
    }
  })
}

describe.each([
  ["project list", projectListContract(harness("projects"))],
  ["documents", documentStoreContract(harness("documents"))],
  [
    "blobs",
    blobStoreContract({
      ...blobs,
      damage: (store, hash) =>
        change(blobs.nameOf(store), (transaction) => {
          const blobs = transaction.objectStore("blobs")
          const request = blobs.get(hash)
          request.onsuccess = () => {
            const bytes = request.result as Uint8Array
            bytes[0]! ^= 1
            blobs.put(bytes, hash)
          }
        }),
    }),
  ],
])("IndexedDB %s", (_, cases) => {
  for (const { name, run } of cases) test(name, run)
})

test("refuses to write once the database was deleted", async () => {
  const name = `deleted-${crypto.randomUUID()}`
  const storage = openIndexedDbStorage(name)
  await storage.blobs.put(new Uint8Array([1]))
  await new Promise((done) => {
    indexedDB.deleteDatabase(name).onsuccess = done
  })
  await expect(storage.blobs.put(new Uint8Array([2]))).rejects.toThrow(
    "closed or deleted"
  )
})

/** A database as version 1 of the app made it, with one project. */
async function createVersion1(
  name: string,
  id: ProjectId,
  hasCopies = false,
  updatedAt = 2000
) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      const database = request.result
      database.createObjectStore("projects", { keyPath: "id" })
      database
        .createObjectStore("updates", { autoIncrement: true })
        .createIndex("project", "project")
      database
        .createObjectStore("versions", { keyPath: ["project", "version.id"] })
        .createIndex("project", "project")
      database.createObjectStore("blobs")
      database.createObjectStore("blobInfo", { keyPath: "hash" })
      if (hasCopies) database.createObjectStore("copies", { keyPath: "id" })
    }
    request.onerror = () => reject(request.error!)
    request.onsuccess = () => resolve(request.result)
  })
  const record = { id, name: "paper", createdAt: 1, updatedAt }
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  doc.getText().insert(0, "Hello old world")
  doc.getText().delete(5, 4)
  doc.getText().insert(11, "!")
  const transaction = database.transaction(["projects", "updates"], "readwrite")
  transaction.objectStore("projects").put(record)
  for (const update of updates) {
    transaction.objectStore("updates").add({ project: id, update })
  }
  await new Promise<void>((done) => (transaction.oncomplete = () => done()))
  // An old tab lets go of it when it hears of the new version.
  database.onversionchange = () => database.close()
  return { record, doc }
}

test.for([false, true])(
  "opens a database from before the history, copies: %s",
  async (hasCopies) => {
    const name = `old-${crypto.randomUUID()}`
    const id = crypto.randomUUID() as ProjectId
    const { record, doc } = await createVersion1(name, id, hasCopies)
    const open = () =>
      hasCopies ? openCopyStorage(name) : openIndexedDbStorage(name)
    const { projects, documents } = open()
    expect(await projects.list()).toEqual([record])
    const { updates, cursor } = await documents.load(id)
    expect([updates.length, cursor]).toEqual([3, 3])

    const time = { start: 2000, end: 2000, user: null }
    const first = { first: 1, seq: 3, ...time }
    const before = await documents.loadHistory(id)
    expect(before).toMatchObject({ parts: [first], completeSince: 3 })
    expect(textsOf(before.parts)).toEqual({ 3: "Hello world!" })
    const version = { id: crypto.randomUUID() as VersionId, name: "x", seq: 2 }
    expect((await documents.nameVersion(id, version)).seq).toBe(3)

    // The project changes before anything is compacted.
    const vector = Y.encodeStateVector(doc)
    doc.getText().insert(0, "> ")
    await documents.append(id, Y.encodeStateAsUpdate(doc, vector))
    await projects.put({ ...record, updatedAt: 9000 })
    await documents.compact(id, 4, Y.encodeStateAsUpdate(doc), "history")
    for (const opened of [documents, open().documents]) {
      const { parts, versions } = await opened.loadHistory(id)
      expect(parts).toMatchObject([first, { first: 4, seq: 4 }])
      expect(textsOf(parts)).toEqual({ 3: "Hello world!", 4: "> Hello world!" })
      expect(versions).toHaveLength(1)
      expect((await opened.load(id)).updates).toHaveLength(1)
    }
  }
)

test("opens an old database whose records lack a time", async () => {
  const name = `old-${crypto.randomUUID()}`
  const id = crypto.randomUUID() as ProjectId
  await createVersion1(name, id, false, NaN)
  const { documents } = openIndexedDbStorage(name)
  const { parts } = await documents.loadHistory(id)
  expect(parts).toMatchObject([{ start: 0, end: 0 }])
  expect(textsOf(parts)).toEqual({ 3: "Hello world!" })
})

test("says that a newer version of the app made the database", async () => {
  const name = `newer-${crypto.randomUUID()}`
  await new Promise<void>((done) => {
    const request = indexedDB.open(name, 99)
    request.onsuccess = () => {
      request.result.close()
      done()
    }
  })
  const error = await openIndexedDbStorage(name)
    .projects.list()
    .catch((e) => e)
  expect(storageProblemOf(error)).toBe("newer")
})

test("folds while two windows write, and loses nothing", async () => {
  const name = `folds-${crypto.randomUUID()}`
  const id = crypto.randomUUID() as ProjectId
  const [a, b] = [1, 2].map(
    () => openIndexedDbStorage(name, { maxHistoryBytes: 5000 }).documents
  )
  const doc = new Y.Doc()
  const text = doc.getText()
  const expected = new Map<number, string>()
  try {
    for (let i = 0; i < 40; i++) {
      vi.setSystemTime(Date.UTC(2026, 0, 1) + i * 11 * 60_000)
      const [one, other] = i % 2 ? [a!, b!] : [b!, a!]
      for (const change of [
        () => text.insert(0, `${i} `.repeat(100)),
        () => text.delete(4, text.length - 4),
      ]) {
        const vector = Y.encodeStateVector(doc)
        change()
        await one.append(id, Y.encodeStateAsUpdate(doc, vector))
      }
      const versionId = crypto.randomUUID() as VersionId
      const version = { id: versionId, name: "x", seq: null }
      const { cursor } = await one.load(id)
      const state = Y.encodeStateAsUpdate(doc)
      // The other one names a moment, and compacts the same.
      const [named] = await Promise.all([
        i % 5 === 0 && other.nameVersion(id, version),
        one.compact(id, cursor, state, "history"),
        other.compact(id, cursor, state, "history"),
      ])
      if (named) expected.set(named.seq, text.toString())
    }
  } finally {
    vi.useRealTimers()
  }
  await vi.waitFor(async () =>
    expect((await a!.loadHistory(id)).completeSince).toBeGreaterThan(0)
  )
  const { parts, versions } = await b!.loadHistory(id)
  const texts = textsOf(parts)
  expect(Object.values(texts).at(-1)).toBe(text.toString())
  expect(versions).toHaveLength(8)
  for (const [seq, text] of expected) expect(texts[seq]).toBe(text)
})

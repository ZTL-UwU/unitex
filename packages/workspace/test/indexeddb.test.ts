import type { ProjectStorage } from "@unitex/project-model"
import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
  type StoreHarness,
} from "@unitex/project-model/contract"
import { describe, expect, test } from "vitest"

import { openIndexedDbStorage } from "../src/indexeddb.ts"

function harness<K extends keyof ProjectStorage>(
  key: K
): StoreHarness<ProjectStorage[K]> & {
  nameOf: (store: ProjectStorage[K]) => string
} {
  const names = new Map<ProjectStorage[K], string>()
  const open = (name: string) => {
    const store = openIndexedDbStorage(name)[key]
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

import {
  hashContent,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type DocumentStore,
  type ProjectId,
  type ProjectList,
  type ProjectRecord,
  type ProjectStorage,
  type SavedVersion,
  type StoredBlob,
  type VersionId,
} from "@unitex/project-model"

/**
 * Projects in the browser's own database. People can clear it at any time, and
 * browsers may do so by themselves, so it is for copies and for development.
 *
 * ```
 * projects   ID                 ProjectRecord
 * updates    rising number      { project, update }
 * versions   [project, ID]      { project, version, state }
 * blobs      hash               bytes
 * blobInfo   hash               StoredBlob, to list files without reading them
 * ```
 */
export function openIndexedDbStorage(name = "unitex"): ProjectStorage {
  const database = new Database(name)
  return {
    projects: new IndexedDbProjects(database),
    documents: new IndexedDbDocuments(database),
    blobs: new IndexedDbBlobs(database),
  }
}

type StoreName = "projects" | "updates" | "versions" | "blobs" | "blobInfo"

class Database {
  readonly #name: string
  #opened: Promise<IDBDatabase> | null = null
  /** Set once the data may be gone, or belongs to a newer version of the app. */
  #lost = false

  constructor(name: string) {
    this.#name = name
  }

  /**
   * Runs `work` in one transaction. `work` must not wait for anything but
   * requests. Resolves when the changes are on the disk.
   */
  async run<T>(
    stores: StoreName[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => T | Promise<T>
  ): Promise<T> {
    if (this.#lost) throw lostError()
    this.#opened ??= this.#open()
    const database = await this.#opened
    if (this.#lost) throw lostError()
    const transaction = database.transaction(stores, mode, {
      durability: "strict",
    })
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("The transaction was aborted"))
    })
    // Below, an error of `work` comes first.
    finished.catch(() => {})
    try {
      const result = await work(transaction)
      // Otherwise the browser asks this page once more before it writes, and
      // drops everything if the page was closed in the meantime.
      if (mode === "readwrite") transaction.commit()
      await finished
      return result
    } catch (error) {
      try {
        transaction.abort()
      } catch {
        // It has ended already.
      }
      // A full disk shows here, and the request itself only says "aborted".
      throw transaction.error ?? error
    }
  }

  #open(): Promise<IDBDatabase> {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.#name, 1)
      request.onupgradeneeded = () => {
        const database = request.result
        database.createObjectStore("projects", { keyPath: "id" })
        database
          .createObjectStore("updates", { autoIncrement: true })
          .createIndex("project", "project")
        database
          .createObjectStore("versions", {
            keyPath: ["project", "version.id"],
          })
          .createIndex("project", "project")
        database.createObjectStore("blobs")
        database.createObjectStore("blobInfo", { keyPath: "hash" })
      }
      request.onerror = () => reject(request.error!)
      request.onsuccess = () => {
        const database = request.result
        // The user cleared the site's data. A new database would be empty, and
        // edits without the text they belong to are of no use in it.
        database.onclose = () => (this.#lost = true)
        // Another tab has a newer version of the app and waits for this one.
        database.onversionchange = () => {
          this.#lost = true
          database.close()
        }
        resolve(database)
      }
    })
    opening.catch(() => (this.#opened = null))
    return opening
  }
}

const lostError = () =>
  new DOMException("The database was closed or deleted", "InvalidStateError")

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error!)
  })
}

class IndexedDbProjects implements ProjectList {
  readonly #database: Database
  constructor(database: Database) {
    this.#database = database
  }

  list(): Promise<ProjectRecord[]> {
    return this.#database.run(["projects"], "readonly", (transaction) =>
      result(transaction.objectStore("projects").getAll())
    )
  }

  async get(id: ProjectId): Promise<ProjectRecord | null> {
    return this.#database.run(
      ["projects"],
      "readonly",
      async (transaction) =>
        ((await result(transaction.objectStore("projects").get(id))) as
          ProjectRecord | undefined) ?? null
    )
  }

  put({ id, name, createdAt, updatedAt }: ProjectRecord): Promise<void> {
    return this.#database.run(["projects"], "readwrite", (transaction) => {
      transaction
        .objectStore("projects")
        .put({ id, name, createdAt, updatedAt })
    })
  }

  delete(id: ProjectId): Promise<void> {
    return this.#database.run(["projects"], "readwrite", (transaction) => {
      transaction.objectStore("projects").delete(id)
    })
  }
}

interface VersionRow {
  project: ProjectId
  version: SavedVersion
  state: Bytes
}

class IndexedDbDocuments implements DocumentStore {
  readonly #database: Database
  constructor(database: Database) {
    this.#database = database
  }

  append(project: ProjectId, update: Uint8Array): Promise<void> {
    return this.#database.run(["updates"], "readwrite", (transaction) => {
      transaction
        .objectStore("updates")
        .add({ project, update: new Uint8Array(update) })
    })
  }

  load(project: ProjectId) {
    return this.#database.run(["updates"], "readonly", async (transaction) => {
      // Both come in the order of the numbers.
      const index = transaction.objectStore("updates").index("project")
      const [rows, numbers] = await Promise.all([
        result<{ update: Bytes }[]>(index.getAll(project)),
        result(index.getAllKeys(project)),
      ])
      return {
        updates: rows.map(({ update }) => update),
        cursor: (numbers.at(-1) as number | undefined) ?? 0,
      }
    })
  }

  compact(project: ProjectId, cursor: number, state: Uint8Array) {
    return this.#database.run(["updates"], "readwrite", async (transaction) => {
      const updates = transaction.objectStore("updates")
      const numbers = (await result(
        updates.index("project").getAllKeys(project)
      )) as number[]
      if (!numbers.includes(cursor)) return
      for (const number of numbers) {
        if (number < cursor) updates.delete(number)
      }
      updates.put({ project, update: new Uint8Array(state) }, cursor)
    })
  }

  delete(project: ProjectId): Promise<void> {
    return this.#database.run(
      ["updates", "versions"],
      "readwrite",
      async (transaction) => {
        for (const name of ["updates", "versions"]) {
          const store = transaction.objectStore(name)
          const keys = await result(store.index("project").getAllKeys(project))
          for (const key of keys) store.delete(key)
        }
      }
    )
  }

  saveVersion(
    project: ProjectId,
    { id, createdAt, name }: SavedVersion,
    state: Uint8Array
  ): Promise<void> {
    return this.#database.run(["versions"], "readwrite", (transaction) => {
      const row: VersionRow = {
        project,
        version: { id, createdAt, name },
        state: new Uint8Array(state),
      }
      transaction.objectStore("versions").put(row)
    })
  }

  async listVersions(project: ProjectId): Promise<SavedVersion[]> {
    const rows = await this.#database.run(
      ["versions"],
      "readonly",
      (transaction) =>
        result<VersionRow[]>(
          transaction.objectStore("versions").index("project").getAll(project)
        )
    )
    return rows
      .map(({ version }) => version)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async loadVersion(project: ProjectId, id: VersionId): Promise<Bytes | null> {
    const row = await this.#database.run(
      ["versions"],
      "readonly",
      (transaction) =>
        result<VersionRow | undefined>(
          transaction.objectStore("versions").get([project, id])
        )
    )
    return row?.state ?? null
  }

  deleteVersion(project: ProjectId, id: VersionId): Promise<void> {
    return this.#database.run(["versions"], "readwrite", (transaction) => {
      transaction.objectStore("versions").delete([project, id])
    })
  }
}

class IndexedDbBlobs implements BlobStore {
  readonly #database: Database
  constructor(database: Database) {
    this.#database = database
  }

  async put(content: Uint8Array): Promise<ContentHash> {
    const bytes = new Uint8Array(content)
    const hash = await hashContent(bytes)
    const info: StoredBlob = {
      hash,
      size: bytes.length,
      storedAt: Date.now(),
    }
    await this.#database.run(
      ["blobs", "blobInfo"],
      "readwrite",
      (transaction) => {
        transaction.objectStore("blobs").put(bytes, hash)
        transaction.objectStore("blobInfo").put(info)
      }
    )
    return hash
  }

  async get(hash: ContentHash): Promise<Bytes | null> {
    const bytes = await this.#database.run(
      ["blobs"],
      "readonly",
      (transaction) =>
        result<Bytes | undefined>(transaction.objectStore("blobs").get(hash))
    )
    if (!bytes) return null
    if ((await hashContent(bytes)) !== hash) {
      throw new Error(`Stored file ${hash} is damaged`)
    }
    return bytes
  }

  async has(hash: ContentHash): Promise<boolean> {
    const count = await this.#database.run(
      ["blobInfo"],
      "readonly",
      (transaction) => result(transaction.objectStore("blobInfo").count(hash))
    )
    return count > 0
  }

  delete(hash: ContentHash): Promise<void> {
    return this.#database.run(
      ["blobs", "blobInfo"],
      "readwrite",
      (transaction) => {
        transaction.objectStore("blobs").delete(hash)
        transaction.objectStore("blobInfo").delete(hash)
      }
    )
  }

  async *list(): AsyncGenerator<StoredBlob> {
    yield* await this.#database.run(["blobInfo"], "readonly", (transaction) =>
      result<StoredBlob[]>(transaction.objectStore("blobInfo").getAll())
    )
  }
}

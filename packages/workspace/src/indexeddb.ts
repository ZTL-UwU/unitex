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
import type { Role } from "@unitex/server-api"

import {
  copyLocalProjects,
  MigrationIssue,
  type MigrationTarget,
} from "./migrate-local.ts"
import { joinConfirmed, type Confirmed } from "./server/confirmed.ts"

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
 * copies     ID                 CopyInfo, only for projects of a server
 * ```
 */
export function openIndexedDbStorage(name = "unitex"): BrowserStorage {
  return storageIn(new Database(name))
}

export interface BrowserStorage extends ProjectStorage {
  /** The database was deleted or closed, and nothing works any more. */
  onLost?(listener: () => void): () => void
}

const storageIn = (database: Database): BrowserStorage => ({
  onLost: (listener) => database.onLost(listener),
  projects: new IndexedDbProjects(database),
  documents: new IndexedDbDocuments(database),
  blobs: new IndexedDbBlobs(database),
})

/** What else there is to know of a project whose original is on a server. */
export interface CopyInfo {
  id: ProjectId
  /** What the person was in it when the server last said so. */
  role: Role
  /** What the server has of the document. A change adds to it. */
  confirmed: Confirmed | null
  /** The binary files that the server had. */
  filesOnServer: ContentHash[]
  /** They have no access any more, and the copy has something unsent. */
  isLost: boolean
  /** How the window was left. Here, it is deleted with everything else. */
  window: unknown
}

export interface CopyChanges extends Partial<Omit<CopyInfo, "id">> {
  filesNotOnServer?: ContentHash[]
}

export interface CopyInfos {
  list(): Promise<CopyInfo[]>
  get(id: ProjectId): Promise<CopyInfo | null>
  /**
   * Adds what is not there yet. Without a role, only if it is there. What the
   * server has is added to what other windows know that it has, and only
   * `filesNotOnServer` takes something away.
   */
  change(id: ProjectId, changes: CopyChanges): Promise<void>
  delete(id: ProjectId): Promise<void>
}

export interface CopyStorage extends BrowserStorage {
  infos: CopyInfos
  /** The database was deleted or closed. Nothing works any more. */
  isGone(): boolean
  /** From now on, nothing can read, write or create the database here. */
  close(): void
}

/** The offline copies of one account's projects, in a database of its own. */
export function openCopyStorage(name: string): CopyStorage {
  const database = new Database(name, true)
  return {
    ...storageIn(database),
    infos: new IndexedDbCopyInfos(database),
    isGone: () => database.isLost,
    close: () => database.close(),
  }
}

/** Windows that have it open lose it, and read and write nothing any more. */
export function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error!)
  })
}

type StoreName =
  "projects" | "updates" | "versions" | "blobs" | "blobInfo" | "copies"

class Database {
  readonly #name: string
  readonly #hasCopies: boolean
  #opened: Promise<IDBDatabase> | null = null
  /** Set once the data may be gone, or belongs to a newer version of the app. */
  #lost = false

  constructor(name: string, hasCopies = false) {
    this.#name = name
    this.#hasCopies = hasCopies
  }

  get isLost(): boolean {
    return this.#lost
  }

  readonly #listeners = new Set<() => void>()

  onLost(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  #lose(): void {
    if (this.#lost) return
    this.#lost = true
    for (const listener of [...this.#listeners]) listener()
  }

  close(): void {
    this.#lose()
    this.#opened?.then((database) => database.close()).catch(() => {})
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
        if (this.#hasCopies) {
          database.createObjectStore("copies", { keyPath: "id" })
        }
      }
      request.onerror = () => reject(request.error!)
      request.onsuccess = () => {
        const database = request.result
        // The user cleared the site's data. A new database would be empty, and
        // edits without the text they belong to are of no use in it.
        database.onclose = () => this.#lose()
        // Another tab has a newer version of the app and waits for this one.
        database.onversionchange = () => {
          this.#lose()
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

async function removeDocument(transaction: IDBTransaction, project: ProjectId) {
  for (const name of ["updates", "versions"]) {
    const store = transaction.objectStore(name)
    const keys = await result(store.index("project").getAllKeys(project))
    for (const key of keys) store.delete(key)
  }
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
        await removeDocument(transaction, project)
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
      throw new MigrationIssue(`Stored file ${hash} is damaged`)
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

class IndexedDbCopyInfos implements CopyInfos {
  readonly #database: Database
  constructor(database: Database) {
    this.#database = database
  }

  list(): Promise<CopyInfo[]> {
    return this.#database.run(["copies"], "readonly", (transaction) =>
      result<CopyInfo[]>(transaction.objectStore("copies").getAll())
    )
  }

  async get(id: ProjectId): Promise<CopyInfo | null> {
    const info = await this.#database.run(
      ["copies"],
      "readonly",
      (transaction) =>
        result<CopyInfo | undefined>(transaction.objectStore("copies").get(id))
    )
    return info ?? null
  }

  change(
    id: ProjectId,
    { filesNotOnServer = [], ...changes }: CopyChanges
  ): Promise<void> {
    return this.#database.run(["copies"], "readwrite", async (transaction) => {
      const store = transaction.objectStore("copies")
      const before = await result<CopyInfo | undefined>(store.get(id))
      const { role } = { ...before, ...changes }
      if (!role) return
      const [old, more] = [before?.confirmed, changes.confirmed]
      const files = new Set(before?.filesOnServer)
      for (const hash of filesNotOnServer) files.delete(hash)
      for (const hash of changes.filesOnServer ?? []) files.add(hash)
      store.put({
        confirmed: null,
        isLost: false,
        window: null,
        ...before,
        ...changes,
        // Another window may know of edits that this one has not heard of.
        ...(old && more && { confirmed: joinConfirmed(old, more) }),
        filesOnServer: [...files],
        id,
        role,
      } satisfies CopyInfo)
    })
  }

  delete(id: ProjectId): Promise<void> {
    return this.#database.run(["copies"], "readwrite", (transaction) => {
      transaction.objectStore("copies").delete(id)
    })
  }
}

/**
 * Only D1's local database. Server accounts have separate databases with
 * a copies store. Remove verified records in one strict commit. Keep shared
 * files while an unreadable project might still need them.
 */
export async function migrateLocalProjects(
  target: MigrationTarget,
  name = "unitex"
): Promise<boolean> {
  const db = new Database(name)
  const stores: StoreName[] = [
    "projects",
    "updates",
    "versions",
    "blobs",
    "blobInfo",
  ]
  try {
    await db.run(stores, "readonly", (tx) => {
      if (tx.db.objectStoreNames.contains("copies"))
        throw new Error("Not local storage")
    })
    const { copied, verified, complete } = await copyLocalProjects(
      storageIn(db),
      target
    )
    await db.run(stores, "readwrite", async (tx) => {
      for (const id of copied) {
        tx.objectStore("projects").delete(id)
        await removeDocument(tx, id)
      }
      if (complete)
        for (const hash of verified) {
          tx.objectStore("blobs").delete(hash)
          tx.objectStore("blobInfo").delete(hash)
        }
    })
    return complete
  } finally {
    db.close()
  }
}

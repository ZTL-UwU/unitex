import {
  foldPartsInTurns,
  hashContent,
  isFoldingWorth,
  isTooLarge,
  MAX_HISTORY_BYTES,
  MAX_NAMED_VERSIONS,
  momentAt,
  recordParts,
  sizeOfParts,
  takingTurns,
  TooManyVersionsError,
  whereToFold,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type DocumentStore,
  type HistoryPart,
  type NamedVersion,
  type ProjectId,
  type ProjectList,
  type ProjectRecord,
  type ProjectStorage,
  type StoredBlob,
  type StoredDocument,
  type StoredHistory,
  type VersionId,
} from "@unitex/project-model"
import type { Role } from "@unitex/server-api"

import { joinConfirmed, type Confirmed } from "./server/confirmed.ts"

/**
 * Projects in the browser's own database. People can clear it at any time, and
 * browsers may do so by themselves, so it is for copies and for development.
 *
 * ```
 * projects   ID                 ProjectRecord
 * updates    rising number      { project, at, update }, not compacted yet
 * documents  project            StoredHead
 * parts      project, seq       { project, ...HistoryPart }
 * versions   project, id        { project, ...NamedVersion }
 * blobs      hash               bytes
 * blobInfo   hash               StoredBlob, to list files without reading them
 * copies     ID                 CopyInfo, only for projects of a server
 * ```
 */
export function openIndexedDbStorage(
  name = "unitex",
  options?: StorageOptions
): BrowserStorage {
  return storageIn(new Database(name), options)
}

interface StorageOptions {
  /** For tests, in place of `MAX_HISTORY_BYTES`. */
  maxHistoryBytes?: number
}

export interface BrowserStorage extends ProjectStorage {
  /** The database was deleted or closed, and nothing works any more. */
  onLost?(listener: () => void): () => void
}

const storageIn = (
  database: Database,
  { maxHistoryBytes = MAX_HISTORY_BYTES }: StorageOptions = {}
): BrowserStorage => ({
  onLost: (listener) => database.onLost(listener),
  projects: new IndexedDbProjects(database),
  documents: new IndexedDbDocuments(database, maxHistoryBytes),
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
   * `filesNotOnServer` takes something away. Says whether it is there now.
   */
  change(id: ProjectId, changes: CopyChanges): Promise<boolean>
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
  | "projects"
  | "updates"
  | "documents"
  | "parts"
  | "versions"
  | "blobs"
  | "blobInfo"
  | "copies"

/** Version 1 had no history. */
const VERSION = 2

/** Creates what is missing, without reading any document. */
function upgrade(
  request: IDBOpenDBRequest,
  before: number,
  hasCopies: boolean
) {
  const database = request.result
  if (before < 1) {
    database.createObjectStore("projects", { keyPath: "id" })
    database
      .createObjectStore("updates", { autoIncrement: true })
      .createIndex("project", "project")
    database.createObjectStore("blobs")
    database.createObjectStore("blobInfo", { keyPath: "hash" })
    if (hasCopies) database.createObjectStore("copies", { keyPath: "id" })
  } else {
    // It was for something else, and always empty.
    database.deleteObjectStore("versions")
  }
  const documents = database.createObjectStore("documents", {
    keyPath: "project",
  })
  database
    .createObjectStore("parts", { keyPath: ["project", "seq"] })
    .createIndex("first", ["project", "first"])
  database.createObjectStore("versions", { keyPath: ["project", "id"] })
  // Their updates have no time. They become the first part of the history when
  // someone asks for it, or when they are compacted.
  const projects = request.transaction!.objectStore("projects").getAll()
  projects.onsuccess = () => {
    for (const { id, updatedAt } of projects.result as ProjectRecord[]) {
      const changedAt = Number.isInteger(updatedAt) ? updatedAt : 0
      documents.put({ ...emptyHead(id), changedAt })
    }
  }
}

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
      const request = indexedDB.open(this.#name, VERSION)
      request.onupgradeneeded = ({ oldVersion }) =>
        upgrade(request, oldVersion, this.#hasCopies)
      request.onerror = () =>
        reject(
          request.error!.name === "VersionError" ? newerError() : request.error!
        )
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

/** Read by `storageProblemOf` in `packages/app-ui`. */
function newerError() {
  const error = new Error("newer")
  error.name = "StorageError"
  return error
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

/** What there is of a document apart from its new updates. */
interface StoredHead {
  project: ProjectId
  /** What `compact` made of all updates until `cursor`. */
  state: Bytes | null
  cursor: number
  /** When that, or an update without a time, last changed. */
  changedAt: number
  /** As in `StoredHistory`. */
  completeSince: number
  /** So that nothing has to read the parts to know that they are too many. */
  historyBytes: number
}
interface StoredUpdate {
  project: ProjectId
  /** Missing if it is from version 1. */
  at?: number
  update: Bytes
}
type StoredPart = HistoryPart & { project: ProjectId }
type StoredVersion = NamedVersion & { project: ProjectId }

const emptyHead = (project: ProjectId): StoredHead => ({
  project,
  state: null,
  cursor: 0,
  changedAt: 0,
  completeSince: 0,
  historyBytes: 0,
})

/** Everything of a project where the key begins with it. */
const ofProject = (project: ProjectId) =>
  IDBKeyRange.bound([project], [project, []])

const HISTORY_STORES: StoreName[] = [
  "updates",
  "documents",
  "parts",
  "versions",
]

class IndexedDbDocuments implements DocumentStore {
  readonly #database: Database
  readonly #maxHistoryBytes: number
  readonly #folding = new Set<ProjectId>()
  /** How large a history was when folding it was not worth it. */
  readonly #triedAt = new Map<ProjectId, number>()
  constructor(database: Database, maxHistoryBytes: number) {
    this.#database = database
    this.#maxHistoryBytes = maxHistoryBytes
  }

  append(project: ProjectId, update: Uint8Array): Promise<void> {
    const at = Date.now()
    return this.#database.run(["updates"], "readwrite", (transaction) => {
      transaction
        .objectStore("updates")
        .add({ project, at, update: new Uint8Array(update) })
    })
  }

  load(project: ProjectId): Promise<StoredDocument> {
    return this.#database.run(
      ["updates", "documents"],
      "readonly",
      async (transaction) => {
        const { state, cursor, updates } = await read(transaction, project)
        return {
          updates: [
            ...(state ? [state] : []),
            ...updates.map(({ update }) => update),
          ],
          cursor: updates.at(-1)?.seq ?? cursor,
        }
      }
    )
  }

  async compact(
    project: ProjectId,
    cursor: number,
    state: Uint8Array,
    keep: "history" | "nothing"
  ): Promise<void> {
    const size = await this.#database.run(
      HISTORY_STORES,
      "readwrite",
      async (transaction) => {
        const { updates: all, ...head } = await read(transaction, project)
        const updates = all.filter(({ seq }) => seq <= cursor)
        const last = updates.at(-1)?.seq ?? (head.state ? head.cursor : null)
        if (last !== cursor) return 0
        if (keep === "nothing") {
          transaction.objectStore("parts").delete(ofProject(project))
          transaction.objectStore("versions").delete(ofProject(project))
          head.changedAt = updates.at(-1)?.at ?? head.changedAt
          head.completeSince = 0
          head.historyBytes = 0
        } else if (updates.length > 0) {
          await record(transaction, head, updates)
        }
        const store = transaction.objectStore("updates")
        for (const { seq } of updates) store.delete(seq)
        transaction
          .objectStore("documents")
          .put({ ...head, state: new Uint8Array(state), cursor })
        return head.historyBytes
      }
    )
    if (keep === "nothing") this.#triedAt.delete(project)
    // Nobody waits for it. If the page ends before, the next one does it.
    if (isTooLarge(size, this.#triedAt.get(project), this.#maxHistoryBytes)) {
      this.#fold(project).catch((error: unknown) => {
        if (!this.#database.isLost) console.warn("Not folded:", error)
      })
    }
  }

  /**
   * It can take seconds, so it is not in one transaction, and others go on. It
   * only replaces what is still as it was.
   */
  async #fold(project: ProjectId): Promise<void> {
    if (this.#folding.has(project)) return
    this.#folding.add(project)
    try {
      const before = await this.#database.run(
        HISTORY_STORES,
        "readonly",
        async (transaction) => {
          const [{ completeSince }, parts, versions] = await Promise.all([
            readHead(transaction, project),
            readParts(transaction, project),
            readVersions(transaction, project),
          ])
          return { completeSince, parts, versions }
        }
      )
      const cut = whereToFold(
        before.parts.map(({ seq, update }) => ({ seq, size: update.length })),
        before.completeSince,
        this.#maxHistoryBytes,
        this.#triedAt.get(project)
      )
      if (cut === null) return
      const old = before.parts.filter(({ seq }) => seq <= cut)
      const stops = new Set([...before.versions.map(({ seq }) => seq), cut])
      const folded = await foldPartsInTurns(
        old,
        stops,
        takingTurns(() => new Promise((resolve) => setTimeout(resolve)))
      )
      const isWorth = isFoldingWorth(old, folded, before.completeSince)
      const isSame = await this.#database.run(
        HISTORY_STORES,
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore("parts")
          const range = IDBKeyRange.bound([project], [project, cut])
          const [head, keys, versions] = await Promise.all([
            readHead(transaction, project),
            result(store.getAllKeys(range)) as Promise<[ProjectId, number][]>,
            readVersions(transaction, project),
          ])
          const isSame =
            head.completeSince === before.completeSince &&
            keys.length === old.length &&
            keys.every(([, seq], i) => seq === old[i]!.seq) &&
            versions.every(({ seq }) => seq > cut || stops.has(seq))
          if (!isSame || !isWorth) return isSame
          store.delete(range)
          for (const part of folded) store.put({ project, ...part })
          transaction.objectStore("documents").put({
            ...head,
            completeSince: cut,
            historyBytes:
              head.historyBytes - sizeOfParts(old) + sizeOfParts(folded),
          } satisfies StoredHead)
          return true
        }
      )
      // Otherwise it is another history now, and this says nothing about it.
      if (!isSame) return
      if (isWorth) this.#triedAt.delete(project)
      else this.#triedAt.set(project, sizeOfParts(before.parts))
    } finally {
      this.#folding.delete(project)
    }
  }

  loadHistory(project: ProjectId, after = 0): Promise<StoredHistory> {
    return this.#database.run(
      HISTORY_STORES,
      "readonly",
      async (transaction) => {
        const [{ updates, ...head }, parts, versions] = await Promise.all([
          read(transaction, project),
          readParts(transaction, project, after),
          readVersions(transaction, project),
        ])
        const { parts: rest, recordedSince } = recordParts(
          { base: baseOf(head), updates, changedAt: head.changedAt },
          versions.map(({ seq }) => seq),
          { after }
        )
        return {
          parts: [...parts, ...rest],
          versions,
          completeSince: recordedSince ?? head.completeSince,
        }
      }
    )
  }

  nameVersion(
    project: ProjectId,
    { id, name, seq }: { id: VersionId; name: string; seq: number | null }
  ): Promise<NamedVersion> {
    return this.#database.run(
      HISTORY_STORES,
      "readwrite",
      async (transaction) => {
        const store = transaction.objectStore("versions")
        const [{ updates, ...head }, versions, cursor] = await Promise.all([
          read(transaction, project),
          readVersions(transaction, project),
          result(
            transaction
              .objectStore("parts")
              .index("first")
              .openCursor(
                IDBKeyRange.bound([project], [project, seq ?? Infinity]),
                "prev"
              )
          ),
        ])
        const existing = versions.find((version) => version.id === id)
        if (existing) return existing
        const moment = momentAt(seq, cursor?.value as StoredPart | undefined, {
          base: baseOf(head),
          updates,
        })
        if (moment === null) throw new Error("There is nothing to name")
        if (versions.length >= MAX_NAMED_VERSIONS) {
          throw new TooManyVersionsError()
        }
        const createdAt = Date.now()
        const version = { id, seq: moment, name, createdAt, createdBy: null }
        store.put({ project, ...version } satisfies StoredVersion)
        return version
      }
    )
  }

  renameVersion(
    project: ProjectId,
    id: VersionId,
    name: string
  ): Promise<void> {
    return this.#database.run(
      ["versions"],
      "readwrite",
      async (transaction) => {
        const store = transaction.objectStore("versions")
        const version = await result<StoredVersion | undefined>(
          store.get([project, id])
        )
        if (version) store.put({ ...version, name })
      }
    )
  }

  deleteVersion(project: ProjectId, id: VersionId): Promise<void> {
    return this.#database.run(["versions"], "readwrite", (transaction) => {
      transaction.objectStore("versions").delete([project, id])
    })
  }

  async delete(project: ProjectId): Promise<void> {
    await this.#database.run(
      HISTORY_STORES,
      "readwrite",
      async (transaction) => {
        const store = transaction.objectStore("updates")
        const keys = await result(store.index("project").getAllKeys(project))
        for (const key of keys) store.delete(key)
        transaction.objectStore("documents").delete(project)
        transaction.objectStore("parts").delete(ofProject(project))
        transaction.objectStore("versions").delete(ofProject(project))
      }
    )
    this.#triedAt.delete(project)
  }
}

async function readHead(
  transaction: IDBTransaction,
  project: ProjectId
): Promise<StoredHead> {
  const head = await result<StoredHead | undefined>(
    transaction.objectStore("documents").get(project)
  )
  return head ?? emptyHead(project)
}

/** All but the history. */
async function read(transaction: IDBTransaction, project: ProjectId) {
  // Both come in the order of the numbers.
  const index = transaction.objectStore("updates").index("project")
  const [head, rows, numbers] = await Promise.all([
    readHead(transaction, project),
    result<StoredUpdate[]>(index.getAll(project)),
    result(index.getAllKeys(project)) as Promise<number[]>,
  ])
  const updates = rows.map(({ at = null, update }, i) => ({
    ...{ seq: numbers[i]!, at, update },
  }))
  return { ...head, updates }
}

async function readParts(
  transaction: IDBTransaction,
  project: ProjectId,
  after = 0
): Promise<HistoryPart[]> {
  const parts = await result<StoredPart[]>(
    transaction
      .objectStore("parts")
      .getAll(IDBKeyRange.bound([project, after], [project, []], true))
  )
  return parts.map(({ project: _, ...part }) => part)
}

async function readVersions(
  transaction: IDBTransaction,
  project: ProjectId
): Promise<NamedVersion[]> {
  const versions = await result<StoredVersion[]>(
    transaction.objectStore("versions").getAll(ofProject(project))
  )
  return versions
    .map(({ project: _, ...version }) => version)
    .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt)
}

/** The history always has what is in the state, unless it has not begun. */
const baseOf = ({
  state,
  cursor,
  historyBytes,
}: Omit<StoredHead, "project">) =>
  state && historyBytes === 0 ? { seq: cursor, update: state } : null

/** Moves updates into the history. Changes `head`, which it does not store. */
async function record(
  transaction: IDBTransaction,
  head: StoredHead,
  updates: { seq: number; at: number | null; update: Bytes }[]
): Promise<void> {
  const { project, changedAt } = head
  const store = transaction.objectStore("parts")
  const [cursor, versions] = await Promise.all([
    result(store.openCursor(ofProject(project), "prev")),
    readVersions(transaction, project),
  ])
  const last = cursor?.value as StoredPart | undefined
  const mayGoOn = last && last.seq > head.completeSince
  const { parts, recordedSince } = recordParts(
    { base: baseOf(head), updates, changedAt },
    versions.map(({ seq }) => seq),
    { last: mayGoOn ? last : undefined }
  )
  if (mayGoOn) {
    store.delete([project, last.seq])
    head.historyBytes -= last.update.length
  }
  // With `last`, the first part is a copy of it that has its project, too.
  for (const part of parts) store.put({ ...part, project })
  head.historyBytes += sizeOfParts(parts)
  head.completeSince = recordedSince ?? head.completeSince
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
  ): Promise<boolean> {
    return this.#database.run(["copies"], "readwrite", async (transaction) => {
      const store = transaction.objectStore("copies")
      const before = await result<CopyInfo | undefined>(store.get(id))
      const { role } = { ...before, ...changes }
      if (!role) return false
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
      return true
    })
  }

  delete(id: ProjectId): Promise<void> {
    return this.#database.run(["copies"], "readwrite", (transaction) => {
      transaction.objectStore("copies").delete(id)
    })
  }
}

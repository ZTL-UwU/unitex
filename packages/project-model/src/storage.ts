import { z } from "zod"

import type { Bytes, ContentHash } from "./bytes.ts"
import type { HistoryPart, NamedVersion } from "./history.ts"
import { projectIdSchema, type ProjectId, type VersionId } from "./ids.ts"

/**
 * Where projects are kept: SQLite, Postgres, IndexedDB, a disk or S3.
 *
 * One `ProjectStorage` holds the projects of one home: this computer, or one
 * server. An app with several homes opens one storage for each, so a server
 * cannot name, read or replace a project of another home, and signing out
 * deletes one storage.
 *
 * Rules for every adapter, checked by `@unitex/project-model/contract`:
 *
 * - When a promise resolves, the change survives a crash.
 * - Each method happens fully or not at all, also when calls overlap.
 * - Something that does not exist reads as null or empty. Deleting it is fine.
 * - Bytes are opaque, with one exception: the history of a document consists of
 *   its Yjs updates, so `compact` with `"history"`, `loadHistory` and
 *   `nameVersion` can read those. The adapter keeps its own copy of all bytes
 *   and returns new ones.
 * - Times are milliseconds since 1970, UTC.
 *
 * Adapters do not check permissions. On a server, the caller does.
 */
export interface ProjectStorage {
  projects: ProjectList
  documents: DocumentStore
  blobs: BlobStore
}

export const projectRecordSchema = z.object({
  id: projectIdSchema,
  name: z.string().min(1).max(200),
  createdAt: z.int(),
  updatedAt: z.int(),
})
/** What a list of projects shows without opening them. */
export type ProjectRecord = z.infer<typeof projectRecordSchema>

export interface ProjectList {
  /** In no particular order. */
  list(): Promise<ProjectRecord[]>
  get(id: ProjectId): Promise<ProjectRecord | null>
  /** Adds the project, or replaces the record with the same ID. */
  put(record: ProjectRecord): Promise<void>
  /** Removes the record only. The caller also deletes the document. */
  delete(id: ProjectId): Promise<void>
}

/** A document as stored: apply `updates` in order to an empty `Y.Doc`. */
export interface StoredDocument {
  updates: Bytes[]
  /**
   * The number of the last update, or 0 if there are none. Numbers rise with
   * every `append` and are never used again, even after `delete`.
   */
  cursor: number
}

/** What happened to a document. See `history.ts`. */
export interface StoredHistory {
  /** Oldest first. */
  parts: HistoryPart[]
  /** In the order of their moments. */
  versions: NamedVersion[]
  /**
   * The moment from which on the history has everything. What was there before
   * is from a time without a history, or was folded. 0 if nothing was.
   */
  completeSince: number
}

/** A project has `MAX_NAMED_VERSIONS` already. */
export class TooManyVersionsError extends Error {
  constructor() {
    super("The project has too many named versions")
    this.name = "TooManyVersionsError"
  }
}

/**
 * Yjs data. A document exists once it has an update.
 *
 * Only `keep: "history"` records something. Then the merged state is apart from
 * the updates that came after it, so that it never gets into the history as if
 * someone had just written it.
 */
export interface DocumentStore {
  /**
   * Adds one Yjs update, and notes the time for the history. Acknowledge an
   * edit only after this resolves.
   */
  append(project: ProjectId, update: Uint8Array): Promise<void>
  load(project: ProjectId): Promise<StoredDocument>
  /**
   * Replaces the updates up to `cursor` with `state`, which holds the same
   * edits merged and takes over the number `cursor`. Later updates stay. Does
   * nothing if no update has that number any more, because someone deleted the
   * document or compacted further in the meantime.
   *
   * With `"history"`, the replaced updates become part of the history. If that
   * is larger than `MAX_HISTORY_BYTES` then, its oldest half is folded some time
   * later, while others go on, if that makes it much smaller. With `"nothing"` they are gone, and so is a
   * history until then, which could not go on without them.
   */
  compact(
    project: ProjectId,
    cursor: number,
    state: Uint8Array,
    keep: "history" | "nothing"
  ): Promise<void>
  /**
   * The parts after the moment `after`, or all, with those of updates that are
   * not compacted yet. A window that has this moment in it comes whole. Rejects
   * if the updates are no Yjs updates.
   */
  loadHistory(project: ProjectId, after?: number): Promise<StoredHistory>
  /**
   * Names a moment, or the present one if `seq` is null. In a window whose
   * updates are merged, that is its end, so the answer has the real one. An ID
   * that is there already keeps what it has. Rejects with
   * `TooManyVersionsError`, or if the project had no content at that time.
   */
  nameVersion(
    project: ProjectId,
    version: { id: VersionId; name: string; seq: number | null }
  ): Promise<NamedVersion>
  renameVersion(project: ProjectId, id: VersionId, name: string): Promise<void>
  /** Removes only the name. */
  deleteVersion(project: ProjectId, id: VersionId): Promise<void>
  /** Removes the document and its history. */
  delete(project: ProjectId): Promise<void>
}

export interface StoredBlob {
  hash: ContentHash
  /** In bytes. */
  size: number
  /** When this content was last put, not first. */
  storedAt: number
}

/** Binary files, named by their content. */
export interface BlobStore {
  /**
   * Stores content and returns its hash, which the store computes itself.
   * Storing the same content again keeps one copy and renews `storedAt`.
   */
  put(content: Uint8Array): Promise<ContentHash>
  /** Rejects if the stored bytes no longer match the hash. */
  get(hash: ContentHash): Promise<Bytes | null>
  has(hash: ContentHash): Promise<boolean>
  delete(hash: ContentHash): Promise<void>
  /**
   * Everything stored, for finding unused files. A file is stored shortly
   * before a document refers to it, so leave recent ones alone.
   */
  list(): AsyncIterable<StoredBlob>
}

import { z } from "zod"

import type { Bytes, ContentHash } from "./bytes.ts"
import {
  projectIdSchema,
  versionIdSchema,
  type ProjectId,
  type VersionId,
} from "./ids.ts"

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
 * - Bytes are opaque. The adapter keeps its own copy and returns new ones.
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

export const savedVersionSchema = z.object({
  id: versionIdSchema,
  createdAt: z.int(),
  /** Null for the versions that the app saves by itself. */
  name: z.string().min(1).max(200).nullable(),
})
/** A point in a project's history. Its content is loaded separately. */
export type SavedVersion = z.infer<typeof savedVersionSchema>

/** Yjs data. A document exists once it has an update or a version. */
export interface DocumentStore {
  /** Adds one Yjs update. Acknowledge an edit only after this resolves. */
  append(project: ProjectId, update: Uint8Array): Promise<void>
  load(project: ProjectId): Promise<StoredDocument>
  /**
   * Replaces the updates up to `cursor` with `state`, which holds the same
   * edits merged and takes over the number `cursor`. Later updates stay. Does
   * nothing if no update has that number any more, because someone deleted the
   * document or compacted further in the meantime.
   */
  compact(project: ProjectId, cursor: number, state: Uint8Array): Promise<void>
  /** Removes the document's updates and versions. */
  delete(project: ProjectId): Promise<void>

  /**
   * Adds a version, or replaces the one with the same ID, as when naming it.
   * `state` is a complete Yjs update that opens without any other data.
   */
  saveVersion(
    project: ProjectId,
    version: SavedVersion,
    state: Uint8Array
  ): Promise<void>
  /** Newest first. */
  listVersions(project: ProjectId): Promise<SavedVersion[]>
  loadVersion(project: ProjectId, id: VersionId): Promise<Bytes | null>
  deleteVersion(project: ProjectId, id: VersionId): Promise<void>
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

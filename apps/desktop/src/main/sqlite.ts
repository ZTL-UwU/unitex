import { createHash, randomUUID } from "node:crypto"
import { existsSync, linkSync, unlinkSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import {
  contentHashSchema,
  projectRecordSchema,
  savedVersionSchema,
  type Bytes,
  type ProjectId,
  type SavedVersion,
  type StoredBlob,
} from "@unitex/project-model"
import { z } from "zod"

import { pack, unpack } from "../frames.ts"
import {
  chunkSize,
  transferLimit,
  type StorageReply,
  type StorageRequest,
} from "../messages.ts"

type Failure = Extract<StorageReply, { error: string }>["error"]
class StorageFailure extends Error {
  readonly reason: Failure
  constructor(reason: Failure) {
    super(reason)
    this.reason = reason
  }
}

function failure(error: unknown): Failure {
  if (error instanceof StorageFailure) return error.reason
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return "damaged"
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOSPC"
  )
    return "full"
  if (error && typeof error === "object" && "errcode" in error) {
    switch (Number(error.errcode) & 255) {
      case 13:
        return "full"
      case 11:
      case 26:
        return "damaged"
    }
  }
  return "failed"
}

// Publish a complete schema without ever opening an existing empty or
// unrecognised file as a fresh project store. linkSync cannot replace a file.
function create(file: string) {
  const temporary = file + "." + randomUUID()
  const db = new DatabaseSync(temporary)
  try {
    try {
      db.exec(`
        PRAGMA fullfsync=ON;
        PRAGMA synchronous=EXTRA;
        BEGIN;
        CREATE TABLE projects(id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT;
        CREATE TABLE updates(cursor INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, data BLOB NOT NULL) STRICT;
        CREATE INDEX byProject ON updates(project,cursor);
        CREATE TABLE versions(project TEXT, id TEXT, created INTEGER NOT NULL, record TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(project,id)) STRICT;
        CREATE TABLE blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL, storedAt INTEGER NOT NULL) STRICT;
        CREATE TABLE migration(done INTEGER NOT NULL) STRICT;
        CREATE TABLE deleted(id TEXT PRIMARY KEY) STRICT;
        INSERT INTO migration VALUES (0);
        PRAGMA user_version=1;
        COMMIT;
      `)
    } finally {
      db.close()
    }
    linkSync(temporary, file)
  } finally {
    unlinkSync(temporary)
  }
}

export function open(file: string) {
  if (!existsSync(file)) create(file)
  // A writable connection can checkpoint a newer app’s WAL on close.
  {
    using probe = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
    const version = probe.prepare("PRAGMA user_version").get()?.user_version
    if (Number(version) > 1) throw new StorageFailure("newer")
    if (version !== 1) throw new StorageFailure("damaged")
  }
  const db = new DatabaseSync(file, { timeout: 5000 })
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA fullfsync=ON; PRAGMA synchronous=FULL"
    )
    if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal")
      throw new StorageFailure("failed")
    if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok")
      throw new StorageFailure("damaged")
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE")
  try {
    const value = work()
    db.exec("COMMIT")
    return value
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK")
  }
}

const digest = (bytes: Bytes) =>
  contentHashSchema.parse(createHash("sha256").update(bytes).digest("hex"))
const recordOf = (row: { record?: unknown }) =>
  projectRecordSchema.parse(JSON.parse(String(row.record)))
const versionOf = (row: { record?: unknown }) =>
  savedVersionSchema.parse(JSON.parse(String(row.record)))

/** One owner in the storage worker. No transaction ever waits for the page. */
export function sqlite(file: string) {
  let db: DatabaseSync
  try {
    db = open(file)
  } catch (error) {
    const reason = failure(error)
    return { close: () => {}, request: (): StorageReply => ({ error: reason }) }
  }
  const sql = db.createTagStore()
  const uploads = new Map<string, { parts: Bytes[]; size: number }>()
  let download: { token: string; bytes: Bytes } | undefined
  function input(data: Bytes | { token: string; size: number }) {
    if (data instanceof Uint8Array) return data
    const current = uploads.get(data.token)
    uploads.delete(data.token)
    if (current?.size !== data.size) throw new StorageFailure("failed")
    return Buffer.concat(current.parts)
  }
  function output(bytes: Bytes, cursor = 0) {
    if (bytes.length > transferLimit) throw new StorageFailure("limit")
    if (bytes.length <= chunkSize) return { data: bytes, cursor }
    const token = randomUUID()
    download = { token, bytes }
    return { data: { token, size: bytes.length }, cursor }
  }
  function append(project: ProjectId, data: Bytes) {
    void sql.run`INSERT INTO updates(project,data) VALUES(${project},${data})`
  }
  function save(project: ProjectId, version: SavedVersion, data: Bytes) {
    void sql.run`INSERT OR REPLACE INTO versions VALUES(${project},${version.id},${version.createdAt},${JSON.stringify(version)},${data})`
  }
  function migrated() {
    const row = sql.get`SELECT done FROM migration`
    if (!row) throw new StorageFailure("damaged")
    return row.done === 1
  }

  function execute(
    r: StorageRequest
  ): Extract<StorageReply, { value: unknown }>["value"] {
    switch (r.op) {
      case "upload": {
        if (r.offset === 0) {
          // The page has at most a file and an edit under way. The oldest is
          // what a page left behind that ended in the middle.
          if (uploads.size >= 3) uploads.delete(uploads.keys().next().value!)
          uploads.set(r.token, { parts: [], size: 0 })
        }
        const upload = uploads.get(r.token)
        if (
          !upload ||
          upload.size !== r.offset ||
          !r.chunk.length ||
          upload.size + r.chunk.length > transferLimit ||
          upload.parts.length >= transferLimit / chunkSize
        )
          throw new StorageFailure("limit")
        upload.parts.push(r.chunk)
        upload.size += r.chunk.length
        return null
      }
      case "download": {
        if (
          !download ||
          download.token !== r.token ||
          r.offset >= download.bytes.length
        )
          throw new StorageFailure("failed")
        const data = download.bytes.slice(r.offset, r.offset + chunkSize)
        if (r.offset + data.length === download.bytes.length)
          download = undefined
        return { data, cursor: 0 }
      }
      case "projects":
        return sql.all`SELECT record FROM projects`.map(recordOf)
      case "project": {
        const row = sql.get`SELECT record FROM projects WHERE id=${r.project}`
        return row ? recordOf(row) : null
      }
      case "putProject":
        void sql.run`INSERT OR REPLACE INTO projects VALUES(${r.record.id},${JSON.stringify(r.record)})`
        break
      case "deleteProject":
        // Even a conflicting D1 original must not resurrect a deleted project.
        transaction(db, () => {
          if (!migrated())
            void sql.run`INSERT OR IGNORE INTO deleted VALUES(${r.project})`
          void sql.run`DELETE FROM projects WHERE id=${r.project}`
        })
        break
      case "append":
        append(r.project, input(r.data))
        break
      case "load": {
        const rows = sql.all`SELECT cursor,data FROM updates WHERE project=${r.project} ORDER BY cursor`
        return output(
          pack(rows.map((row) => row.data as Bytes)),
          Number(rows.at(-1)?.cursor ?? 0)
        )
      }
      case "compact": {
        const state = input(r.data)
        transaction(db, () => {
          if (
            sql.run`UPDATE updates SET data=${state} WHERE project=${r.project} AND cursor=${r.cursor}`
              .changes
          ) {
            void sql.run`DELETE FROM updates WHERE project=${r.project} AND cursor<${r.cursor}`
          }
        })
        break
      }
      case "deleteDocument":
        transaction(db, () => {
          void sql.run`DELETE FROM updates WHERE project=${r.project}`
          void sql.run`DELETE FROM versions WHERE project=${r.project}`
        })
        break
      case "saveVersion":
        save(r.project, r.version, input(r.data))
        break
      case "versions":
        return sql.all`SELECT record FROM versions WHERE project=${r.project} ORDER BY created DESC,id`.map(
          versionOf
        )
      case "version": {
        const row = sql.get`SELECT data FROM versions WHERE project=${r.project} AND id=${r.id}`
        return row ? output(row.data as Bytes) : null
      }
      case "deleteVersion":
        void sql.run`DELETE FROM versions WHERE project=${r.project} AND id=${r.id}`
        break
      case "putBlob": {
        const bytes = input(r.data)
        const hash = digest(bytes)
        void sql.run`INSERT INTO blobs VALUES(${hash},${bytes},${Date.now()}) ON CONFLICT(hash) DO UPDATE SET storedAt=excluded.storedAt,data=excluded.data`
        return hash
      }
      case "blob": {
        const row = sql.get`SELECT data FROM blobs WHERE hash=${r.hash}`
        if (!row) return null
        const bytes = row.data as Bytes
        if (digest(bytes) !== r.hash) throw new StorageFailure("damaged")
        return output(bytes)
      }
      case "hasBlob":
        return !!sql.get`SELECT 1 FROM blobs WHERE hash=${r.hash}`
      case "deleteBlob":
        void sql.run`DELETE FROM blobs WHERE hash=${r.hash}`
        break
      case "blobs":
        return sql.all`SELECT hash,length(data) AS size,storedAt FROM blobs` as unknown as StoredBlob[]
      case "migrated":
        return migrated()
      case "finishMigration":
        transaction(db, () =>
          db.exec("UPDATE migration SET done=1; DELETE FROM deleted")
        )
        break
      case "import": {
        const project = r.record.id
        const [header, ...parts] = unpack(input(r.data))
        if (!header) throw new StorageFailure("damaged")
        const versions = z
          .array(savedVersionSchema)
          .parse(JSON.parse(new TextDecoder().decode(header)))
        if (versions.length > parts.length) throw new StorageFailure("damaged")
        return transaction(db, () => {
          if (
            migrated() ||
            sql.get`SELECT 1 FROM deleted WHERE id=${project}` ||
            sql.get`SELECT 1 FROM projects WHERE id=${project}` ||
            sql.get`SELECT 1 FROM updates WHERE project=${project}` ||
            sql.get`SELECT 1 FROM versions WHERE project=${project}`
          )
            return false
          void sql.run`INSERT INTO projects VALUES(${project},${JSON.stringify(r.record)})`
          versions.forEach((version, i) => save(project, version, parts[i]!))
          for (const update of parts.slice(versions.length))
            append(project, update)
          return true
        })
      }
    }
    return null
  }
  return {
    close: () => db.close(),
    request(r: StorageRequest): StorageReply {
      try {
        return { value: execute(r) }
      } catch (error) {
        return { error: failure(error) }
      }
    },
  }
}

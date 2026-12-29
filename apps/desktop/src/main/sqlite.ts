import { createHash, randomUUID } from "node:crypto"
import { existsSync, linkSync, unlinkSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import {
  contentHashSchema,
  encodeParts,
  foldPartsInTurns,
  isFoldingWorth,
  MAX_HISTORY_BYTES,
  MAX_NAMED_VERSIONS,
  momentAt,
  namedVersionSchema,
  projectRecordSchema,
  recordParts,
  takingTurns,
  whereToFold,
  type Bytes,
  type HistoryPart,
  type NamedVersion,
  type ProjectId,
  type StoredBlob,
} from "@unitex/project-model"
import { z } from "zod"

import { pack } from "../frames.ts"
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

/** Version 1 had no history. */
const VERSION = 2

/**
 * What version 2 adds. It reads no document, so it is quick whatever is in
 * there: old updates have no time, and become the first part of the history
 * when someone asks for it, or when they are compacted.
 *
 * - `documents`: the merged state, which has all updates until `cursor`.
 *   `changedAt` is for that and for updates without a time.
 * - `parts`: the history. It has what is in the state, or nothing.
 */
const addHistory = `
  ALTER TABLE updates ADD COLUMN at INTEGER;
  CREATE TABLE documents(project TEXT PRIMARY KEY, cursor INTEGER NOT NULL, state BLOB, changedAt INTEGER NOT NULL, completeSince INTEGER NOT NULL) STRICT;
  CREATE TABLE parts(project TEXT NOT NULL, seq INTEGER NOT NULL, first INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(project,seq)) STRICT;
  CREATE TABLE versions(project TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(project,id)) STRICT;
  INSERT INTO documents SELECT id,0,NULL,COALESCE(CASE WHEN json_valid(record) THEN CAST(json_extract(record,'$.updatedAt') AS INTEGER) END,0),0 FROM projects;
  PRAGMA user_version=${VERSION};
`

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
        CREATE TABLE blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL, storedAt INTEGER NOT NULL) STRICT;
        ${addHistory}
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
    if (Number(version) > VERSION) throw new StorageFailure("newer")
    if (version !== 1 && version !== VERSION)
      throw new StorageFailure("damaged")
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
    if (db.prepare("PRAGMA user_version").get()?.user_version === 1) {
      // The old table was for something else, and always empty.
      transaction(db, () => db.exec("DROP TABLE versions;" + addHistory))
    }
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
  namedVersionSchema.parse(JSON.parse(String(row.record)))

/** One owner in the storage worker. No transaction ever waits for the page. */
export function sqlite(
  file: string,
  { maxHistoryBytes = MAX_HISTORY_BYTES } = {}
) {
  let db: DatabaseSync
  try {
    db = open(file)
  } catch (error) {
    const reason = failure(error)
    return { close: () => {}, request: (): StorageReply => ({ error: reason }) }
  }
  const sql = db.createTagStore()
  const uploads = new Map<string, { parts: Bytes[]; size: number }>()
  /** The one that was read last comes last. */
  const downloads = new Map<string, Bytes>()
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
    // Each window has one under way. The oldest is what a window left behind
    // that ended in the middle.
    if (downloads.size >= 8) downloads.delete(downloads.keys().next().value!)
    downloads.set(token, bytes)
    return { data: { token, size: bytes.length }, cursor }
  }
  function append(project: ProjectId, data: Bytes) {
    void sql.run`INSERT INTO updates(project,data,at) VALUES(${project},${data},${Date.now()})`
  }

  /** What `compact` made, and what came after it. */
  function read(project: ProjectId) {
    const row = sql.get`SELECT * FROM documents WHERE project=${project}`
    const updates =
      sql.all`SELECT cursor,at,data FROM updates WHERE project=${project} ORDER BY cursor`.map(
        ({ cursor, at, data }) => ({
          ...{ seq: Number(cursor), at: at === null ? null : Number(at) },
          update: data as Bytes,
        })
      )
    return {
      state: (row?.state ?? null) as Bytes | null,
      cursor: Number(row?.cursor ?? 0),
      changedAt: Number(row?.changedAt ?? 0),
      completeSince: Number(row?.completeSince ?? 0),
      updates,
    }
  }
  type Read = ReturnType<typeof read>
  /** Those after a moment. */
  const partsOf = (project: ProjectId, after: number) =>
    sql.all`SELECT * FROM parts WHERE project=${project} AND seq>${after} ORDER BY seq`.map(
      (row): HistoryPart => ({
        ...{ first: Number(row.first), seq: Number(row.seq), user: null },
        ...{ start: Number(row.start), end: Number(row.end) },
        update: row.data as Bytes,
      })
    )
  const sizesOf = (project: ProjectId) =>
    sql.all`SELECT seq,length(data) AS size FROM parts WHERE project=${project} ORDER BY seq` as unknown as {
      seq: number
      size: number
    }[]
  const versionsOf = (project: ProjectId) =>
    sql.all`SELECT record FROM versions WHERE project=${project}`
      .map(versionOf)
      .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt)
  const hasParts = (project: ProjectId) =>
    !!sql.get`SELECT 1 FROM parts WHERE project=${project} LIMIT 1`
  const baseOf = (project: ProjectId, { state, cursor }: Read) =>
    state && !hasParts(project) ? { seq: cursor, update: state } : null
  function putPart(project: ProjectId, part: HistoryPart) {
    const { seq, first, start, end, update } = part
    void sql.run`INSERT INTO parts(project,seq,first,start,end,data) VALUES(${project},${seq},${first},${start},${end},${update})`
  }

  function compact(
    project: ProjectId,
    cursor: number,
    state: Bytes,
    keep: "history" | "nothing"
  ) {
    const before = read(project)
    let { changedAt, completeSince } = before
    const updates = before.updates.filter(({ seq }) => seq <= cursor)
    const end = updates.at(-1)?.seq ?? (before.state ? before.cursor : null)
    if (end !== cursor) return
    if (keep === "nothing") {
      void sql.run`DELETE FROM parts WHERE project=${project}`
      void sql.run`DELETE FROM versions WHERE project=${project}`
      changedAt = updates.at(-1)?.at ?? changedAt
      completeSince = 0
      triedAt.delete(project)
    } else if (updates.length > 0) {
      const lastSeq = Number(
        sql.get`SELECT max(seq) AS seq FROM parts WHERE project=${project}`!.seq
      )
      const [last] =
        lastSeq > completeSince ? partsOf(project, lastSeq - 1) : []
      const { parts, recordedSince } = recordParts(
        { base: baseOf(project, before), updates, changedAt },
        versionsOf(project).map(({ seq }) => seq),
        { last }
      )
      if (last)
        void sql.run`DELETE FROM parts WHERE project=${project} AND seq=${lastSeq}`
      for (const part of parts) putPart(project, part)
      completeSince = recordedSince ?? completeSince
    }
    void sql.run`DELETE FROM updates WHERE project=${project} AND cursor<=${cursor}`
    void sql.run`INSERT OR REPLACE INTO documents(project,cursor,state,changedAt,completeSince) VALUES(${project},${cursor},${state},${changedAt},${completeSince})`
  }

  let isClosed = false
  const folding = new Set<ProjectId>()
  /** How large a history was when folding it was not worth it. */
  const triedAt = new Map<ProjectId, number>()
  const completeSinceOf = (project: ProjectId) =>
    Number(
      sql.get`SELECT completeSince FROM documents WHERE project=${project}`
        ?.completeSince ?? 0
    )

  /**
   * Makes a history smaller that is too large. That can take seconds, so other
   * requests get their turn, and it only replaces what is still as it was.
   */
  async function fold(project: ProjectId) {
    const completeSince = completeSinceOf(project)
    const sizes = sizesOf(project)
    const cut = whereToFold(
      sizes,
      completeSince,
      maxHistoryBytes,
      triedAt.get(project)
    )
    if (cut === null || folding.has(project)) return
    folding.add(project)
    try {
      const old = partsOf(project, 0).filter(({ seq }) => seq <= cut)
      const stops = new Set([...versionsOf(project).map(({ seq }) => seq), cut])
      const pause = async () => {
        await new Promise((resolve) => setImmediate(resolve))
        if (isClosed) throw new Error("Closed")
      }
      const folded = await foldPartsInTurns(old, stops, takingTurns(pause))
      const isWorth = isFoldingWorth(old, folded, completeSince)
      // Its last step can end after a pause without one more.
      await pause()
      transaction(db, () => {
        const now = sizesOf(project).filter(({ seq }) => seq <= cut)
        const isSame =
          completeSinceOf(project) === completeSince &&
          now.length === old.length &&
          now.every(({ seq }, i) => seq === old[i]!.seq) &&
          versionsOf(project).every(({ seq }) => seq > cut || stops.has(seq))
        // Otherwise it is another history now, and this says nothing about it.
        if (!isSame) return
        if (!isWorth) {
          triedAt.set(
            project,
            sizes.reduce((sum, { size }) => sum + size, 0)
          )
          return
        }
        triedAt.delete(project)
        void sql.run`DELETE FROM parts WHERE project=${project} AND seq<=${cut}`
        for (const part of folded) putPart(project, part)
        void sql.run`UPDATE documents SET completeSince=${cut} WHERE project=${project}`
      })
    } finally {
      folding.delete(project)
    }
  }

  function nameVersion({
    project,
    version: id,
    name,
    seq,
  }: Extract<StorageRequest, { op: "nameVersion" }>): NamedVersion {
    const versions = versionsOf(project)
    const existing = versions.find((version) => version.id === id)
    if (existing) return existing
    const document = read(project)
    const { updates } = document
    const before = seq ?? Number.MAX_SAFE_INTEGER
    const row = sql.get`SELECT first,seq FROM parts WHERE project=${project} AND first<=${before} ORDER BY seq DESC LIMIT 1`
    const moment = momentAt(
      seq,
      row && { first: Number(row.first), seq: Number(row.seq) },
      { base: baseOf(project, document), updates }
    )
    if (moment === null) throw new StorageFailure("failed")
    if (versions.length >= MAX_NAMED_VERSIONS)
      throw new StorageFailure("too-many-versions")
    const createdAt = Date.now()
    const version = { id, seq: moment, name, createdAt, createdBy: null }
    void sql.run`INSERT INTO versions VALUES(${project},${id},${JSON.stringify(version)})`
    return version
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
        const bytes = downloads.get(r.token)
        if (!bytes || r.offset >= bytes.length)
          throw new StorageFailure("failed")
        const data = bytes.slice(r.offset, r.offset + chunkSize)
        downloads.delete(r.token)
        if (r.offset + data.length < bytes.length) downloads.set(r.token, bytes)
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
        void sql.run`DELETE FROM projects WHERE id=${r.project}`
        break
      case "append":
        append(r.project, input(r.data))
        break
      case "load": {
        const { state, cursor, updates } = read(r.project)
        return output(
          pack([
            ...(state ? [state] : []),
            ...updates.map(({ update }) => update),
          ]),
          updates.at(-1)?.seq ?? cursor
        )
      }
      case "compact": {
        const state = input(r.data)
        transaction(db, () => compact(r.project, r.cursor, state, r.keep))
        // Nobody waits for it. If the app ends before, it comes next time.
        fold(r.project).catch((error: unknown) => {
          if (!isClosed) console.warn("The history was not folded:", error)
        })
        break
      }
      case "history": {
        const document = read(r.project)
        const { updates, changedAt } = document
        const versions = versionsOf(r.project)
        const { parts, recordedSince } = recordParts(
          { base: baseOf(r.project, document), updates, changedAt },
          versions.map(({ seq }) => seq),
          { after: r.after }
        )
        const all = [...partsOf(r.project, r.after), ...parts]
        const completeSince = recordedSince ?? document.completeSince
        const { data } = output(encodeParts(all))
        return { data, versions, completeSince }
      }
      case "nameVersion":
        return transaction(db, () => nameVersion(r))
      case "renameVersion": {
        const { project, version } = r
        const row = sql.get`SELECT record FROM versions WHERE project=${project} AND id=${version}`
        if (!row) break
        const record = JSON.stringify({ ...versionOf(row), name: r.name })
        void sql.run`UPDATE versions SET record=${record} WHERE project=${project} AND id=${version}`
        break
      }
      case "deleteVersion":
        void sql.run`DELETE FROM versions WHERE project=${r.project} AND id=${r.version}`
        break
      case "deleteDocument":
        transaction(db, () => {
          void sql.run`DELETE FROM updates WHERE project=${r.project}`
          void sql.run`DELETE FROM documents WHERE project=${r.project}`
          void sql.run`DELETE FROM parts WHERE project=${r.project}`
          void sql.run`DELETE FROM versions WHERE project=${r.project}`
        })
        triedAt.delete(r.project)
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
    }
    return null
  }
  return {
    close: () => {
      isClosed = true
      db.close()
    },
    request(r: StorageRequest): StorageReply {
      try {
        return { value: execute(r) }
      } catch (error) {
        return { error: failure(error) }
      }
    },
  }
}

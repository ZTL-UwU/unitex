import { setImmediate } from "node:timers/promises"

import {
  filesInUpdates,
  foldPartsInTurns,
  gatherParts,
  isFoldingWorth,
  MAX_HISTORY_BYTES,
  MAX_NAMED_VERSIONS,
  type Bytes,
  type ContentHash,
  type HistoryPart,
  type NamedVersion,
  type PartInfo,
  sizeOfParts,
  type TimedUpdate,
  type VersionId,
  whereToFold,
} from "@unitex/project-model"
import {
  encodeHistoryPartsStart,
  type ProjectHistory,
} from "@unitex/server-api"
import { and, asc, count, eq, gt, gte, lte, sql, sum } from "drizzle-orm"

import { logError, patiently, type Database } from "../database.ts"
import { noProject, RequestError } from "../http.ts"
import {
  document,
  documentPart,
  documentVersion,
  project,
  user,
} from "../schema.ts"
import {
  inBatches,
  insertParts,
  isDocument,
  isPart,
  isVersion,
  loadUpdates,
  MAX_QUERY_BYTES,
  MAX_QUERY_ROWS,
  type DocumentKey,
} from "./documents.ts"
import { applyWithin, TooSlow } from "./yjs.ts"

/**
 * The history of documents: `document_part`, and after that the updates that
 * are not merged yet. `documents.ts` adds to it when it merges updates.
 *
 * A history can be larger than the memory should be, so parts are read about
 * 1 MB at a time, whether they are sent or folded. Folding still has the whole
 * document and its result in memory, and so there is one folding at a time for
 * the whole server.
 */

/** Nobody else is served while one part is applied. */
const MAX_APPLY_MS = 2000
/**
 * How long one folding may take in all. The largest take a few seconds. More
 * means that the memory is full, such as when a very large document is open.
 */
const MAX_FOLD_MS = 20_000
/** Let others have a turn while folding. */
const SLICE_MS = 50
/** If folding is too slow for a history, it will still be soon after. */
const FOLD_AGAIN_MS = 24 * 60 * 60_000
/** Sooner for people who ask, as the server may only have been busy. */
const ANSWER_AGAIN_MS = 10 * 60_000
/** Someone can name a moment while its window is being folded. */
const FOLD_ATTEMPTS = 3
/**
 * Nobody can name more when a history is this many times over its limit. High,
 * because ordinary typing that is not worth folding also counts.
 */
const MAX_NAMING = 4
/** How long to keep what viewers got last. */
const KEEP_FOLDED_MS = 60_000
/** Unless it takes more memory than this. */
const MAX_KEPT_BYTES = 8 * 1024 * 1024

/** A part in the database. */
interface StoredPart extends PartInfo {
  index: number
}

/** A part from the snapshot query, with its update when the history is small. */
interface SnapshotPart extends StoredPart {
  update: Bytes | null
}

/** Who is asking for a history, or null for people who only read or comment. */
export interface HistoryReader {
  account: string
  lastVisit: ProjectHistory["lastVisit"]
}

/** Something else changed the parts while they were being read. */
class HistoryChanged extends Error {
  override readonly name = "HistoryChanged"
}

class Stopped extends Error {}

/** Someone named a moment that folding would lose. */
class VersionAdded extends Error {}

const sizeOf = sql<number>`octet_length(${documentPart.update})`.mapWith(Number)

/** The merged parts after a number, without what is in them. */
async function listParts(
  db: Database,
  key: DocumentKey,
  { after = 0, upTo }: { after?: number; upTo?: number } = {}
): Promise<StoredPart[]> {
  const rows = await db
    .select({
      first: documentPart.first,
      seq: documentPart.seq,
      index: documentPart.index,
      start: documentPart.startAt,
      end: documentPart.endAt,
      // Null if the account was deleted.
      user: user.id,
      bytes: sizeOf,
    })
    .from(documentPart)
    .leftJoin(user, eq(user.id, documentPart.userId))
    .where(
      and(
        isPart(key),
        gt(documentPart.seq, after),
        upTo === undefined ? undefined : lte(documentPart.seq, upTo)
      )
    )
    .orderBy(asc(documentPart.seq), asc(documentPart.index))
  return rows.map((row) => ({
    ...row,
    start: row.start.getTime(),
    end: row.end.getTime(),
  }))
}

/** What is in parts from `listParts`. Rejects if they have changed since. */
async function* readParts(
  db: Database,
  key: DocumentKey,
  parts: readonly StoredPart[]
): AsyncGenerator<HistoryPart> {
  const place = sql`(${documentPart.seq}, ${documentPart.index})`
  const placeOf = ({ seq, index }: StoredPart) =>
    sql`(${seq}::bigint, ${index}::integer)`
  for (const batch of inBatches(parts, ({ bytes }) => bytes)) {
    const rows = await db
      .select({
        seq: documentPart.seq,
        index: documentPart.index,
        update: documentPart.update,
      })
      .from(documentPart)
      .where(
        and(
          isPart(key),
          sql`${place} between ${placeOf(batch[0]!)} and ${placeOf(batch.at(-1)!)}`
        )
      )
      .orderBy(asc(documentPart.seq), asc(documentPart.index))
    if (rows.length !== batch.length) throw new HistoryChanged()
    for (const [i, { index, bytes, ...part }] of batch.entries()) {
      const row = rows[i]!
      if (
        row.seq !== part.seq ||
        row.index !== index ||
        row.update.length !== bytes
      ) {
        throw new HistoryChanged()
      }
      yield { ...part, update: row.update as Bytes }
    }
  }
}

const toVersion = (row: typeof documentVersion.$inferSelect): NamedVersion => ({
  id: row.id as string as VersionId,
  seq: row.seq,
  name: row.name,
  createdAt: row.createdAt.getTime(),
  createdBy: row.createdBy,
})

interface RawSummary {
  doc: {
    seq: number
    complete_since?: number
    complete_since_at?: string | null
  } | null
  versions: {
    id: string
    seq: number
    name: string
    created_at: string
    created_by: string | null
  }[]
  people: { id: string; name: string; changed: boolean }[]
}

const toMs = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : Date.parse(value)

const toBytes = (value: Uint8Array): Bytes =>
  new Uint8Array(value.buffer, value.byteOffset, value.byteLength) as Bytes

const rowsOf = <T>(result: unknown): T[] => (result as { rows: T[] }).rows

function summaryFragments(key: DocumentKey, reader: HistoryReader | null) {
  const docSql = reader
    ? sql`(
        select row_to_json(d) from (
          select
            seq,
            complete_since,
            case when complete_since > 0 then coalesce(
              (select max(end_at) from document_part
               where project_id = ${key.project} and kind = ${key.kind}
                 and seq = document.complete_since),
              (select at from document_update
               where project_id = ${key.project} and kind = ${key.kind}
                 and seq = document.complete_since)
            ) end as complete_since_at
          from document
          where project_id = ${key.project} and kind = ${key.kind}
        ) d
      )`
    : sql`(
        select row_to_json(d) from (
          select seq
          from document
          where project_id = ${key.project} and kind = ${key.kind}
        ) d
      )`

  const versionsSql = reader
    ? sql`coalesce((
        select json_agg(v) from (
          select id, seq, name, created_at, created_by
          from document_version
          where project_id = ${key.project} and kind = ${key.kind}
          order by seq asc, created_at asc
        ) v
      ), '[]'::json)`
    : sql`coalesce((
        select json_agg(v) from (
          select id, seq, name, created_at, null::uuid as created_by
          from document_version
          where project_id = ${key.project} and kind = ${key.kind}
          order by seq asc, created_at asc
        ) v
      ), '[]'::json)`

  const changedSql = reader?.lastVisit
    ? sql`coalesce((
        id in (
          select user_id from document_part
          where project_id = ${key.project} and kind = ${key.kind}
            and seq > ${reader.lastVisit.seq}
            and end_at > ${new Date(reader.lastVisit.at).toISOString()}::timestamptz
        )
        or id in (
          select user_id from document_update
          where project_id = ${key.project} and kind = ${key.kind}
            and seq > ${reader.lastVisit.seq}
        )
      ), false)`
    : sql`false`

  const peopleSql = reader
    ? sql`coalesce((
        select json_agg(p) from (
          select id, name, ${changedSql} as changed
          from "user"
          where id in (select user_id from document_part where project_id = ${key.project} and kind = ${key.kind})
             or id in (select user_id from document_update where project_id = ${key.project} and kind = ${key.kind})
             or id in (select created_by from document_version where project_id = ${key.project} and kind = ${key.kind})
          order by name asc, id asc
        ) p
      ), '[]'::json)`
    : sql`'[]'::json`

  return { docSql, versionsSql, peopleSql }
}

function parseSummary(
  raw: RawSummary,
  reader: HistoryReader | null
): ProjectHistory {
  const latest = Number(raw.doc?.seq ?? 0)
  const versions: NamedVersion[] = raw.versions.map((v) => ({
    id: v.id as VersionId,
    seq: Number(v.seq),
    name: v.name,
    createdAt: Date.parse(v.created_at),
    createdBy: reader ? v.created_by : null,
  }))
  if (!reader) {
    return {
      latest,
      versions,
      people: [],
      lastVisit: null,
      changedBy: [],
      completeSince: null,
    }
  }
  const completeSeq = Number(raw.doc?.complete_since ?? 0)
  const completeAt = raw.doc?.complete_since_at
    ? Date.parse(raw.doc.complete_since_at)
    : null
  return {
    latest,
    versions,
    people: raw.people.map(({ id, name }) => ({ id, name })),
    lastVisit: reader.lastVisit,
    changedBy: raw.people
      .filter(({ id, changed }) => changed && id !== reader.account)
      .map(({ id }) => id),
    completeSince: { seq: completeSeq, at: completeAt },
  }
}

/** What `getHistory` answers. `reader` is null for those who only read. */
export async function describeHistory(
  db: Database,
  key: DocumentKey,
  reader: HistoryReader | null
): Promise<ProjectHistory> {
  const { docSql, versionsSql, peopleSql } = summaryFragments(key, reader)
  const result = await db.execute(
    sql`select ${docSql} as doc, ${versionsSql} as versions, ${peopleSql} as people`
  )
  const [row] = rowsOf<RawSummary>(result)
  return parseSummary(row!, reader)
}

interface SnapshotRow {
  row_kind: number
  summary: RawSummary | string | null
  first: number | string | null
  seq: number | string | null
  index: number | string | null
  start_at: Date | string | null
  end_at: Date | string | null
  user_id: string | null
  bytes: number | string | null
  update: Uint8Array | null
}

/**
 * Reads the summary, merged parts after `after` (including their updates when
 * small enough to fit in one query), and unmerged updates after `after`, all
 * from one consistent snapshot in a single round trip.
 */
async function readHistorySnapshot(
  db: Database,
  key: DocumentKey,
  after: number,
  reader: HistoryReader | null
): Promise<{
  summary: ProjectHistory
  infos: SnapshotPart[]
  updates: TimedUpdate[]
}> {
  const { docSql, versionsSql, peopleSql } = summaryFragments(key, reader)
  const result = await db.execute(sql`
    with totals as materialized (
      select
        coalesce(sum(octet_length(update)), 0) as total_bytes,
        count(*) as total_rows
      from document_part
      where project_id = ${key.project} and kind = ${key.kind} and seq > ${after}
    )
    select
      0 as row_kind,
      json_build_object(
        'doc', ${docSql},
        'versions', ${versionsSql},
        'people', ${peopleSql}
      ) as summary,
      null::bigint as first,
      null::bigint as seq,
      null::integer as index,
      null::timestamptz as start_at,
      null::timestamptz as end_at,
      null::uuid as user_id,
      null::integer as bytes,
      null::bytea as update
    union all
    select
      1 as row_kind,
      null::json as summary,
      dp.first,
      dp.seq,
      dp.index,
      dp.start_at,
      dp.end_at,
      u.id as user_id,
      octet_length(dp.update) as bytes,
      case
        when t.total_bytes <= ${MAX_QUERY_BYTES} and t.total_rows <= ${MAX_QUERY_ROWS}
        then dp.update
        else null
      end as update
    from document_part dp
    cross join totals t
    left join "user" u on u.id = dp.user_id
    where dp.project_id = ${key.project} and dp.kind = ${key.kind} and dp.seq > ${after}
    union all
    select
      2 as row_kind,
      null::json as summary,
      null::bigint as first,
      du.seq,
      null::integer as index,
      du.at as start_at,
      null::timestamptz as end_at,
      du.user_id,
      null::integer as bytes,
      du.update
    from document_update du
    where du.project_id = ${key.project} and du.kind = ${key.kind} and du.seq > ${after}
    order by row_kind asc, seq asc, index asc
  `)

  let rawSummary: RawSummary | undefined
  const infos: SnapshotPart[] = []
  const updates: TimedUpdate[] = []
  for (const row of rowsOf<SnapshotRow>(result)) {
    const kind = Number(row.row_kind)
    if (kind === 0) {
      rawSummary =
        typeof row.summary === "string"
          ? (JSON.parse(row.summary) as RawSummary)
          : (row.summary as RawSummary)
    } else if (kind === 1) {
      infos.push({
        first: Number(row.first),
        seq: Number(row.seq),
        index: Number(row.index),
        start: toMs(row.start_at!),
        end: toMs(row.end_at!),
        user: row.user_id,
        bytes: Number(row.bytes),
        update: row.update ? toBytes(row.update) : null,
      })
    } else {
      updates.push({
        seq: Number(row.seq),
        at: toMs(row.start_at!),
        user: row.user_id,
        update: toBytes(row.update!),
      })
    }
  }
  return { summary: parseSummary(rawSummary!, reader), infos, updates }
}

const noVersion = () =>
  new RequestError("not-found", "The project has no such version")

export async function renameVersion(
  db: Database,
  key: DocumentKey,
  id: VersionId,
  name: string
): Promise<void> {
  const renamed = await db
    .update(documentVersion)
    .set({ name })
    .where(and(isVersion(key), eq(documentVersion.id, id)))
    .returning({ id: documentVersion.id })
  if (!renamed.length) throw noVersion()
}

export async function deleteVersion(
  db: Database,
  key: DocumentKey,
  id: VersionId
): Promise<void> {
  await db
    .delete(documentVersion)
    .where(and(isVersion(key), eq(documentVersion.id, id)))
}

/** Hears how long the server was busy, also with what fails then. */
type OnWork = (ms: number) => void

function timed<T>(onWork: OnWork, work: () => T): T {
  const start = performance.now()
  try {
    return work()
  } finally {
    onWork(performance.now() - start)
  }
}

export interface HistoryAnswer {
  body: ReadableStream<Uint8Array>
  bytes: number
}

/** Sends pieces one by one, as fast as they are read. */
function streamOf(
  pieces: AsyncGenerator<Uint8Array> | Generator<Uint8Array>
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await pieces.next()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        if (!(error instanceof HistoryChanged)) {
          logError("Cannot read a history", error)
        }
        controller.error(error)
      }
    },
    async cancel() {
      await pieces.return(undefined)
    },
  })
}

const sizesOf = (parts: readonly HistoryPart[]): PartInfo[] =>
  parts.map(({ update, ...part }) => ({ ...part, bytes: update.length }))

const sumOf = (parts: readonly PartInfo[]) =>
  parts.reduce((all, { bytes }) => all + bytes, 0)

/** How long the answer is that begins with `start`. */
const lengthOf = (start: Bytes, parts: readonly PartInfo[]) =>
  start.length + sumOf(parts)

const idOf = ({ project, kind }: DocumentKey) => `${project} ${kind}`

export type HistoryKeeper = ReturnType<typeof createHistoryKeeper>

/** The part of it that needs memory or time, or knows the limits. */
export function createHistoryKeeper(
  db: Database,
  maxBytes = MAX_HISTORY_BYTES,
  maxFoldMs = MAX_FOLD_MS
) {
  let isStopping = false
  let last: Promise<unknown> = Promise.resolve()
  /** Projects whose history waits to be folded. */
  const waiting = new Set<string>()
  /** Those where that took too long, and when that was. */
  const slow = new Map<string, number>()
  /** Those where it was not worth it, and how many bytes they had. */
  const triedAt = new Map<string, number>()
  let kept:
    { of: string; folded: HistoryPart[]; timer: NodeJS.Timeout } | undefined

  const isSlow = (key: DocumentKey, forMs: number) =>
    Date.now() < (slow.get(idOf(key)) ?? -Infinity) + forMs

  function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(() => {
      if (isStopping) throw new Stopped("The server is stopping")
      return work()
    })
    last = result.catch(() => {})
    return result
  }

  /** Folds while others are served. Remembers if that takes too long. */
  async function fold(
    key: DocumentKey,
    parts: AsyncIterable<HistoryPart>,
    stops: Iterable<number>,
    onWork: OnWork = () => {}
  ) {
    const start = performance.now()
    let turnEnds = start + SLICE_MS
    try {
      const folded = await foldPartsInTurns(
        parts,
        stops,
        async () => {
          if (performance.now() - start >= maxFoldMs) {
            throw new TooSlow("It takes too long")
          }
          if (performance.now() < turnEnds) return
          await setImmediate()
          if (isStopping) throw new Stopped("The server is stopping")
          turnEnds = performance.now() + SLICE_MS
        },
        (doc, update) =>
          timed(onWork, () => applyWithin(MAX_APPLY_MS, doc, update))
      )
      slow.delete(idOf(key))
      return folded
    } catch (error) {
      if (error instanceof TooSlow) slow.set(idOf(key), Date.now())
      throw error
    }
  }

  /** Which part of a history to fold, or null if it is not large enough. */
  async function findLimit(key: DocumentKey) {
    const [row] = await db
      .select({
        completeSince: document.completeSince,
        state: sql<number>`octet_length(${document.state})`.mapWith(Number),
      })
      .from(document)
      .where(isDocument(key))
    if (!row) return null
    const parts = await db
      .select({ seq: documentPart.seq, size: sizeOf })
      .from(documentPart)
      .where(isPart(key))
      .orderBy(asc(documentPart.seq))
    const total = parts.reduce((all, { size }) => all + size, 0)
    if (total < 2 * row.state) return null
    const { completeSince } = row
    const tried = triedAt.get(idOf(key))
    const upTo = whereToFold(parts, completeSince, maxBytes, tried)
    return upTo === null ? null : { completeSince, upTo, total }
  }

  /** Folds the oldest half. False if someone named a moment in it meanwhile. */
  async function foldOldest(key: DocumentKey): Promise<boolean> {
    const limit = await findLimit(key)
    if (!limit) return true
    const { upTo, completeSince, total } = limit
    const isBefore = and(isVersion(key), lte(documentVersion.seq, upTo))
    const listStops = async (tx: Database) =>
      (
        await tx
          .select({ seq: documentVersion.seq })
          .from(documentVersion)
          .where(isBefore)
      ).map(({ seq }) => seq)

    const stops = new Set([...(await listStops(db)), upTo])
    const infos = await listParts(db, key, { upTo })
    const folded = await fold(key, readParts(db, key, infos), stops)
    const isWorth = isFoldingWorth(
      infos.map(({ seq, bytes }) => ({ seq, update: { length: bytes } })),
      folded,
      completeSince
    )

    return db
      .transaction(async (tx) => {
        // Deleting the project waits from here on, and does not take its rows
        // the other way round. Editing and naming go on.
        const there = await tx
          .select({ id: project.id })
          .from(project)
          .where(eq(project.id, key.project))
          .for("key share")
        if (!there.length) return true
        const isOld = and(isPart(key), lte(documentPart.seq, upTo))
        const old = isWorth
          ? (
              await tx
                .delete(documentPart)
                .where(isOld)
                .returning({ seq: documentPart.seq })
            ).length
          : await tx.$count(documentPart, isOld)
        if (old !== infos.length) throw new HistoryChanged()
        if (isWorth) await insertParts(tx, key, folded)
        // Whoever names a moment holds this row too. So either they see the new
        // parts, or this sees their version. Edits only wait for these last two.
        const [row] = await tx
          .select({ completeSince: document.completeSince })
          .from(document)
          .where(isDocument(key))
          .for("no key update")
        if (row?.completeSince !== completeSince) throw new HistoryChanged()
        if ((await listStops(tx)).some((seq) => !stops.has(seq))) {
          throw new VersionAdded()
        }
        // Only now, as it says nothing about a history that has changed.
        if (!isWorth) {
          triedAt.set(idOf(key), total)
          return true
        }
        await tx
          .update(document)
          .set({ completeSince: upTo })
          .where(isDocument(key))
        return true
      }, patiently)
      .then((isDone) => {
        if (isWorth) triedAt.delete(idOf(key))
        return isDone
      })
      .catch((error: Error) => {
        if (error instanceof VersionAdded) return false
        throw error
      })
  }

  /** Everything, folded to the named versions and now, without times. */
  async function foldForReaders(key: DocumentKey, onWork: OnWork) {
    const { summary, infos, updates } = await readHistorySnapshot(
      db,
      key,
      0,
      null
    )
    const stops = [
      ...new Set([...summary.versions.map(({ seq }) => seq), summary.latest]),
    ]
    const of = JSON.stringify([key.project, key.kind, stops])
    if (kept?.of === of) return { summary, folded: kept.folded }
    // Someone else may have found out while this waited for its turn.
    if (isSlow(key, ANSWER_AGAIN_MS)) throw new TooSlow()

    const hasInline = infos.every((info) => info.update !== null)
    async function* parts() {
      if (hasInline) {
        for (const { index: _, bytes: __, update, ...part } of infos) {
          yield { ...part, update: update! }
        }
      } else {
        yield* readParts(db, key, infos)
      }
      yield* timed(onWork, () => gatherParts(updates, stops))
    }
    const folded = await fold(key, parts(), stops, onWork)
    for (const part of folded) {
      part.start = 0
      part.end = 0
    }
    clearTimeout(kept?.timer)
    kept = undefined
    if (sizeOfParts(folded) <= MAX_KEPT_BYTES) {
      const timer = setTimeout(() => (kept = undefined), KEEP_FOLDED_MS).unref()
      kept = { of, folded, timer }
    }
    return { summary, folded }
  }

  return {
    /** Forgets what it knows about the history of a deleted project. */
    forget(key: DocumentKey): void {
      slow.delete(idOf(key))
      triedAt.delete(idOf(key))
    },

    /** Folds the oldest half later, if the history is too large. */
    foldIfLarge(key: DocumentKey): void {
      const id = idOf(key)
      if (waiting.has(id) || isSlow(key, FOLD_AGAIN_MS)) return
      waiting.add(id)
      oneAtATime(async () => {
        waiting.delete(id)
        for (let i = 0; i < FOLD_ATTEMPTS; i++) {
          if (await foldOldest(key)) return
        }
      }).catch((error: unknown) => {
        if (error instanceof Stopped) return
        logError(`Cannot fold the history of project ${key.project}`, error)
      })
    },

    /**
     * The summary and parts after a number, with times and authors. Reads
     * large histories in batches while they are sent. The answer breaks off if
     * they are folded meanwhile, which happens too rarely to do more about it.
     */
    async parts(
      key: DocumentKey,
      after: number,
      reader: HistoryReader,
      onWork: OnWork = () => {}
    ): Promise<HistoryAnswer> {
      const { summary, infos, updates } = await readHistorySnapshot(
        db,
        key,
        after,
        reader
      )
      const stops = [
        ...summary.versions.map(({ seq }) => seq),
        ...(summary.completeSince ? [summary.completeSince.seq] : []),
      ]
      const ids = new Set(summary.people.map(({ id }) => id))
      const rest = timed(onWork, () => gatherParts(updates, stops)).map(
        (part) => ({
          ...part,
          user: part.user !== null && ids.has(part.user) ? part.user : null,
        })
      )
      const all: PartInfo[] = [
        ...infos.map(({ update: _, index: __, ...part }) => part),
        ...sizesOf(rest),
      ]
      const start = encodeHistoryPartsStart(summary, all)
      const hasInline = infos.every((info) => info.update !== null)
      async function* pieces() {
        yield start
        if (hasInline) {
          for (const info of infos) yield info.update!
        } else {
          for await (const { update } of readParts(db, key, infos)) yield update
        }
        for (const { update } of rest) yield update
      }
      return { body: streamOf(pieces()), bytes: lengthOf(start, all) }
    },

    /**
     * The same for people who only read the project, see `foldForReaders`.
     */
    async partsForReaders(
      key: DocumentKey,
      onWork: OnWork = () => {}
    ): Promise<HistoryAnswer> {
      const { summary, folded } = await oneAtATime(() =>
        foldForReaders(key, onWork)
      ).catch((error: unknown) => {
        if (error instanceof TooSlow) {
          throw new RequestError("too-large", "This history takes too long")
        }
        if (error instanceof Stopped || error instanceof HistoryChanged) {
          throw new RequestError("storage-unavailable", "Try again")
        }
        throw error
      })
      const all = sizesOf(folded)
      const start = encodeHistoryPartsStart(summary, all)
      function* pieces() {
        yield start
        for (const { update } of folded) yield update
      }
      return { body: streamOf(pieces()), bytes: lengthOf(start, all) }
    },

    /** Names a moment, the last stored one if `seq` is null. */
    nameVersion: (
      key: DocumentKey,
      account: string,
      { id, name, seq }: { id: VersionId; name: string; seq: number | null }
    ): Promise<NamedVersion> =>
      db.transaction(async (tx) => {
        // Until the end, nothing is merged, and no folding can finish.
        const [row] = await tx
          .select({ seq: document.seq })
          .from(document)
          .where(isDocument(key))
          .for("no key update")
        const isThis = and(isVersion(key), eq(documentVersion.id, id))
        const [before] = await tx.select().from(documentVersion).where(isThis)
        if (before) return toVersion(before)
        if (!row) {
          if (!(await tx.$count(project, eq(project.id, key.project)))) {
            throw noProject()
          }
          throw new RequestError("invalid-request", "The project is empty")
        }
        if (seq !== null && seq > row.seq) {
          throw new RequestError("invalid-request", "Nothing has that number")
        }

        const [{ versions } = { versions: 0 }] = await tx
          .select({ versions: count() })
          .from(documentVersion)
          .where(isVersion(key))
        if (versions >= MAX_NAMED_VERSIONS) {
          throw new RequestError("too-large", "It has too many versions")
        }
        // Folding keeps the text of all versions. Together they could take up
        // any amount of space, and folding them all of the memory.
        const [size] = await tx
          .select({ bytes: sum(sizeOf).mapWith(Number) })
          .from(documentPart)
          .where(isPart(key))
        if ((size?.bytes ?? 0) > MAX_NAMING * maxBytes) {
          throw new RequestError("too-large", "Its history is too large")
        }

        const wanted = seq ?? row.seq
        // Of a merged window, only the end is known.
        const [window] = await tx
          .select({ seq: documentPart.seq })
          .from(documentPart)
          .where(and(isPart(key), gte(documentPart.seq, wanted)))
          .orderBy(asc(documentPart.seq))
          .limit(1)
        const [made] = await tx
          .insert(documentVersion)
          .values({
            projectId: key.project,
            kind: key.kind,
            id,
            seq: window?.seq ?? wanted,
            name,
            createdAt: new Date(),
            createdBy: account,
          })
          .returning()
        return toVersion(made!)
      }),

    /** The binary files that the history mentions. */
    async files(key: DocumentKey): Promise<Set<ContentHash>> {
      // In this order, because updates become parts and never the other way.
      const updates = await loadUpdates(db, key)
      const files = filesInUpdates(updates.map(({ update }) => update))
      const infos = await listParts(db, key)
      for await (const { update } of readParts(db, key, infos)) {
        for (const hash of filesInUpdates([update])) files.add(hash)
      }
      return files
    },

    /** Resolves when nothing is folded any more. */
    async settled(): Promise<void> {
      await last
    },

    async stop(): Promise<void> {
      isStopping = true
      clearTimeout(kept?.timer)
      await last
    },
  }
}

import { randomUUID } from "node:crypto"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import type { ProjectId, VersionId } from "@unitex/project-model"
import { decodeHistoryParts } from "@unitex/server-api"
import { eq, sql } from "drizzle-orm"
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres"
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { Client } from "pg"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  migrationsFolder,
  openDatabase,
  type Database,
} from "../src/database.ts"
import * as schema from "../src/schema.ts"
import { appendUpdates, compactDocument } from "../src/sync/documents.ts"
import { createHistoryKeeper } from "../src/sync/history.ts"
import { applyWithin } from "../src/sync/yjs.ts"
import {
  documentIn,
  partsIn,
  replay,
  slowEdits,
  sourceOf,
  textIn,
  writer,
} from "./history-helpers.ts"
import {
  createPostgresDatabase,
  startServer,
  type Person,
  type TestServer,
} from "./server.ts"
import { connect, firstContent } from "./sync-client.ts"

const postgresUrl = process.env["UNITEX_TEST_DATABASE_URL"]
const MINUTE = 60_000

let server: TestServer
let ann: Person
let ben: Person

beforeAll(async () => {
  server = await startServer()
  ann = await server.person("ann")
  ben = await server.person("ben")
})
afterAll(() => server.close())

const newVersion = () => randomUUID() as string as VersionId

/** Two people who write and delete for hours, with a name now and then. */
async function longHistory(windows: number) {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const log = writer(server.db, id)
  let at = Date.now() - 10_000 * MINUTE
  let seed = 7
  const random = (limit: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % limit
  }
  const go = async (count: number) => {
    for (let i = 0; i < count; i++) {
      at += 11 * MINUTE
      for (let k = 0; k < 6; k++) {
        const who = random(2) ? ann : ben
        log.edit(who.id, at, (text) => {
          const place = random(text.length + 1)
          if (text.length < 4000 || random(3)) {
            text.insert(place, `${random(1e9)} `.repeat(1 + random(40)))
          } else text.delete(place, Math.min(3000, text.length - place))
        })
      }
      if (i % 5 === 4) await log.merge()
    }
    await log.merge()
  }
  log.start(ann.id, at)
  await go(windows)
  const parts = async () =>
    decodeHistoryParts(
      await ann.client.getHistoryParts({ params: { project: id, after: 0 } })
    ).parts
  const name = async (seq: number | null) =>
    ann.client.nameVersion({
      params: { project: id, version: newVersion() },
      body: { name: "Draft", seq },
    })
  return { id, key: sourceOf(id), log, go, parts, name }
}

const bytesOf = (parts: { update: Uint8Array }[]) =>
  parts.reduce((sum, { update }) => sum + update.length, 0)

/** Folds with this limit in place of 32 MiB. */
async function fold(key: ReturnType<typeof sourceOf>, maxBytes: number) {
  const keeper = createHistoryKeeper(server.db, maxBytes)
  keeper.foldIfLarge(key)
  await keeper.settled()
}

test("the oldest half of a large history is folded, and versions stay exact", async () => {
  const { id, key, log, go, parts, name } = await longHistory(60)
  const before = await parts()
  const windows = [...new Set(before.map(({ seq }) => seq))]
  const named = [windows[3]!, windows[4]!, windows[20]!, windows[50]!]
  for (const seq of named) expect((await name(seq)).seq).toBe(seq)
  const size = bytesOf(before)

  await fold(key, size + 1)
  expect(await parts()).toEqual(before)

  await fold(key, size - 1)
  const after = await parts()
  const { completeSince } = await documentIn(server.db, id)
  expect(completeSince).toBeGreaterThan(windows[20]!)
  expect(completeSince).toBeLessThan(windows[50]!)
  const params = { project: id }
  const history = await ann.client.getHistory({ params })
  const endedAt = before
    .filter(({ seq }) => seq === completeSince)
    .map(({ end }) => end)
  expect(history.completeSince).toEqual({
    ...{ seq: completeSince, at: Math.max(...endedAt) },
  })
  const old = after.filter(({ seq }) => seq <= completeSince)
  expect(old.map(({ seq, user }) => [seq, user])).toEqual(
    [windows[3], windows[4], windows[20], completeSince].map((seq) => [
      seq,
      null,
    ])
  )
  expect(after.filter(({ seq }) => seq > completeSince)).toEqual(
    before.filter(({ seq }) => seq > completeSince)
  )
  expect(bytesOf(old)).toBeLessThan(size / 4)
  const texts = replay(after)
  for (const [seq, text] of texts) expect(text).toBe(log.texts.get(seq))
  for (const seq of named) expect(texts.has(seq)).toBe(true)

  // It goes on, and is folded again.
  await go(60)
  const { seq } = await name(null)
  await go(20)
  await fold(key, size)
  const again = await parts()
  expect((await documentIn(server.db, id)).completeSince).toBeGreaterThan(
    completeSince
  )
  const later = replay(again)
  for (const [seq, text] of later) expect(text).toBe(log.texts.get(seq))
  for (const one of [...named, seq]) expect(later.has(one)).toBe(true)
  expect(later.get(log.seq)).toBe(log.text())
}, 30_000)

test("a window ends where the history begins to be complete", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const log = writer(server.db, id)
  const start = Date.now() - 5 * MINUTE
  log.start(ann.id, start)
  log.edit(ann.id, start, (text) => text.insert(0, "old "))
  await log.store()
  // As the migration leaves it.
  await server.db
    .update(schema.document)
    .set({ completeSince: 2 })
    .where(eq(schema.document.projectId, id))
  log.edit(ben.id, start + MINUTE, (text) => text.insert(0, "new "))
  await log.store()
  const check = async () => {
    const { parts, summary } = decodeHistoryParts(
      await ann.client.getHistoryParts({ params: { project: id, after: 0 } })
    )
    expect(parts.map(({ first, seq }) => [first, seq])).toEqual([
      [1, 2],
      [3, 3],
    ])
    expect(summary.completeSince).toEqual({ seq: 2, at: start })
    const { completeSince } = await ann.client.getHistory({
      params: { project: id },
    })
    expect(completeSince).toEqual({ seq: 2, at: start })
  }
  await check()
  await log.merge()
  await check()
})

test("a history that is mostly the document is not folded", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const log = writer(server.db, id)
  log.start(ann.id, 1)
  for (let i = 1; i < 10; i++) {
    log.edit(ann.id, i * 11 * MINUTE, (text) =>
      text.insert(0, "x".repeat(1000))
    )
  }
  await log.merge()
  await fold(sourceOf(id), 1000)
  expect((await documentIn(server.db, id)).completeSince).toBe(0)
})

test("a history that folding makes hardly smaller stays complete", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const log = writer(server.db, id)
  log.start(ann.id, 1)
  // Typing with gaps: little is deleted, and every gap is a piece.
  const type = async (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      log.edit(ann.id, i * MINUTE, (text) => {
        text.insert((i * 7919) % (text.length + 1), `word${i} `)
      })
    }
    await log.merge()
    // The document is not what this is about.
    await server.db
      .update(schema.document)
      .set({ state: new Uint8Array(1) })
      .where(eq(schema.document.projectId, id))
  }
  await type(1, 300)
  const before = await partsIn(server.db, id)
  const keeper = createHistoryKeeper(server.db, bytesOf(before) - 1)
  const setCompleteSince = (completeSince: number) =>
    server.db
      .update(schema.document)
      .set({ completeSince })
      .where(eq(schema.document.projectId, id))
  const isTried = async () => {
    const select = vi.spyOn(server.db, "select")
    keeper.foldIfLarge(sourceOf(id))
    await keeper.settled()
    const queries = select.mock.calls.length
    select.mockRestore()
    // Without a try, it only looks at the sizes.
    return queries > 2
  }
  // An attempt says nothing about a history that is another one by its end.
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const { transaction } = server.db
  const spy = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce(async (...args) => {
      spy.mockRestore()
      await setCompleteSince(1)
      return transaction.apply(server.db, args) as never
    })
  expect(await isTried()).toBe(true)
  expect(errors).toHaveBeenCalled()
  errors.mockRestore()
  await setCompleteSince(0)

  expect(await isTried()).toBe(true)
  expect(await isTried()).toBe(false)
  // As if the project was deleted, and came back with the same ID.
  keeper.forget(sourceOf(id))
  expect(await isTried()).toBe(true)
  await type(300, 320)
  expect(await isTried()).toBe(false)
  await type(320, 450)
  expect(await isTried()).toBe(true)
  expect((await documentIn(server.db, id)).completeSince).toBe(0)
  expect((await partsIn(server.db, id)).slice(0, before.length)).toEqual(before)
})

test("folding loses nothing that is written or named meanwhile", async () => {
  const { id, key, log, go, parts, name } = await longHistory(40)
  const before = await parts()
  const windows = [...new Set(before.map(({ seq }) => seq))]
  const { transaction } = server.db
  let named: number | undefined
  const spy = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce(async (...args) => {
      // It has folded, and now wants to write that.
      spy.mockRestore()
      await go(3)
      named = (await name(windows[7]!)).seq
      await name(null)
      return transaction.apply(server.db, args) as never
    })
  await fold(key, bytesOf(before) - 1)
  expect(named).toBe(windows[7])
  expect((await documentIn(server.db, id)).completeSince).toBeGreaterThan(0)
  const after = await parts()
  expect(after.length).toBeLessThan(before.length)
  const texts = replay(after)
  expect(texts.has(named!)).toBe(true)
  for (const [seq, text] of texts) expect(text).toBe(log.texts.get(seq))
  expect(texts.get(log.seq)).toBe(log.text())
})

test("nobody can keep any amount of text with versions", async () => {
  const { key, parts } = await longHistory(20)
  const keeper = createHistoryKeeper(server.db, bytesOf(await parts()) / 5)
  const naming = keeper.nameVersion(key, ann.id, {
    ...{ id: newVersion(), name: "Draft", seq: null },
  })
  await expect(naming).rejects.toMatchObject({ code: "too-large" })
})

test("an answer breaks off if the parts change while it is sent", async () => {
  // Larger than MAX_QUERY_BYTES (1 MiB) so parts are streamed in batches.
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const key = sourceOf(id)
  const log = writer(server.db, id)
  log.start(ann.id, 1)
  for (let i = 1; i <= 3; i++) {
    log.edit(ann.id, i * 11 * MINUTE, (text) => {
      text.delete(0, text.length)
      text.insert(0, String(i).repeat(600 * 1024))
    })
  }
  await log.merge()
  const parts = async () =>
    decodeHistoryParts(
      await ann.client.getHistoryParts({ params: { project: id, after: 0 } })
    ).parts
  const size = bytesOf(await parts())
  const keeper = createHistoryKeeper(server.db)
  const { body } = await keeper.parts(key, 0, {
    account: ann.id,
    lastVisit: null,
  })
  const reader = body.getReader()
  await fold(key, size - 1)
  const rest = async () => {
    while (!(await reader.read()).done);
  }
  await expect(rest()).rejects.toThrow()
  // And the next one is whole again.
  expect(replay(await parts()).size).toBeGreaterThan(0)
  expect((await documentIn(server.db, id)).completeSince).toBeGreaterThan(0)
})

test("a gzip-compressed answer that breaks off is still seen as broken", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const key = sourceOf(id)
  const log = writer(server.db, id)
  log.start(ann.id, 1)
  for (let i = 1; i <= 3; i++) {
    log.edit(ann.id, i * 11 * MINUTE, (text) => {
      text.delete(0, text.length)
      text.insert(0, String(i).repeat(600 * 1024))
    })
  }
  await log.merge()
  const size = bytesOf(
    decodeHistoryParts(
      await ann.client.getHistoryParts({ params: { project: id, after: 0 } })
    ).parts
  )
  // Trigger a fold right when the first streamed batch is about to be read.
  const { select } = server.db
  let folded = false
  const spy = vi.spyOn(server.db, "select").mockImplementation((...args) => {
    const query = select.apply(server.db, args as never)
    if (folded) return query
    const origFrom = query.from.bind(query)
    query.from = ((table: unknown) => {
      const builder = origFrom(table as never)
      if (table === schema.documentPart && !folded) {
        folded = true
        spy.mockRestore()
        const origOrderBy = builder.orderBy.bind(builder)
        builder.orderBy = ((...orderArgs: unknown[]) => {
          const ordered = origOrderBy(...(orderArgs as never[]))
          return fold(key, size - 1).then(() => ordered) as never
        }) as never
      }
      return builder
    }) as never
    return query
  })
  const response = await ann.fetch(`/api/v1/projects/${id}/history/parts/0`, {
    headers: { "accept-encoding": "gzip" },
  })
  expect(response.headers.get("content-encoding")).toBe("gzip")
  await expect(response.arrayBuffer()).rejects.toThrow()
  expect(folded).toBe(true)
})

test("sends a history that is larger than one query", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const log = writer(server.db, id)
  log.start(ann.id, 1)
  for (let i = 1; i <= 3; i++) {
    log.edit(ann.id, i * 11 * MINUTE, (text) => {
      text.delete(0, text.length)
      text.insert(0, String(i).repeat(1500 * 1024))
    })
  }
  await log.merge()
  const url = (await server.listen()).replace("ws", "http")
  const cookie = [...ann.cookies].map((pair) => pair.join("=")).join("; ")
  const response = await fetch(`${url}/api/v1/projects/${id}/history/parts/0`, {
    headers: { cookie, "accept-encoding": "identity" },
  })
  const bytes = new Uint8Array(await response.arrayBuffer())
  expect(response.headers.get("content-length")).toBe(String(bytes.length))
  const texts = replay(decodeHistoryParts(bytes).parts)
  expect([...texts]).toEqual([...log.texts].filter(([seq]) => texts.has(seq)))
  expect(texts.size).toBeGreaterThan(3)
  // Also works compressed over HTTP.
  const gzipped = await fetch(`${url}/api/v1/projects/${id}/history/parts/0`, {
    headers: { cookie, "accept-encoding": "gzip" },
  })
  expect(gzipped.headers.get("content-encoding")).toBe("gzip")
  expect(
    decodeHistoryParts(new Uint8Array(await gzipped.arrayBuffer()))
  ).toEqual(decodeHistoryParts(bytes))
}, 15_000)

test("others are served while a history is folded", async () => {
  const { key, parts } = await longHistory(30)
  const before = await parts()
  const keeper = createHistoryKeeper(server.db, bytesOf(before) - 1)
  let longest = 0
  let last = performance.now()
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  }, 1)
  keeper.foldIfLarge(key)
  await keeper.settled()
  clearInterval(timer)
  expect(longest).toBeLessThan(1000)
})

test("edits made to be slow do not hold up the server", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const eve = await server.person("eve")
  await server.addMember(id, eve, "viewer")
  const key = sourceOf(id)
  const updates = slowEdits(12_000).map((update, i) => ({
    ...{ seq: i + 1, at: 1, user: ann.id, update },
  }))
  await appendUpdates(server.db, key, 0, updates, false)
  // In one part, they are no longer in the order that makes them fast.
  const state = new Uint8Array([0, 0])
  const seq = updates.length
  await compactDocument(server.db, key, { seq, state, updates, touch: false })
  const before = await partsIn(server.db, id)

  const dan = await server.person("dan")
  await server.addMember(id, dan, "viewer")
  const ask = async ({ client }: Person) => {
    const start = performance.now()
    const asking = client.getHistoryParts({
      params: { project: id, after: 0 },
    })
    const { code } = await asking.then(
      () => ({ code: "ok" }),
      (error: { code: string }) => error
    )
    return { code, isFast: performance.now() - start < 1000 }
  }
  expect(await ask(eve)).toEqual({ code: "too-large", isFast: false })
  // Eve has to pay for it, and for others the server knows it already.
  expect(await ask(eve)).toEqual({ code: "too-many-requests", isFast: true })
  expect(await ask(dan)).toEqual({ code: "too-large", isFast: true })
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const start = performance.now()
  await fold(key, 1000)
  expect(performance.now() - start).toBeLessThan(5000)
  expect(log).toHaveBeenCalled()
  log.mockRestore()
  expect(await partsIn(server.db, id)).toEqual(before)
}, 20_000)

test("folding that takes too long in all is given up, and nothing is lost", async () => {
  const { id, key, parts } = await longHistory(20)
  const before = await partsIn(server.db, id)
  const all = await parts()
  const keeper = createHistoryKeeper(server.db, bytesOf(all) - 1, 0)
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  keeper.foldIfLarge(key)
  await keeper.settled()
  expect(errors).toHaveBeenCalledTimes(1)
  // Not again after each time that edits are merged.
  keeper.foldIfLarge(key)
  await keeper.settled()
  expect(errors).toHaveBeenCalledTimes(1)
  errors.mockRestore()
  await expect(keeper.partsForReaders(key)).rejects.toMatchObject({
    code: "too-large",
  })
  expect(await partsIn(server.db, id)).toEqual(before)
  const { body } = await keeper.parts(key, 0, {
    account: ann.id,
    lastVisit: null,
  })
  const bytes = new Uint8Array(await new Response(body).arrayBuffer())
  expect(decodeHistoryParts(bytes).parts).toEqual(all)
})

test("a time limit for one part does not hold for those after it", async () => {
  const doc = new Y.Doc()
  doc.getText().insert(0, "abc")
  const before = Y.encodeStateAsUpdate(doc)
  doc.getText().delete(0, 1)
  const copy = new Y.Doc()
  Y.applyUpdate(copy, before)
  const deleted: Y.Transaction["deleteSet"][] = []
  copy.on("afterTransaction", (one) => void deleted.push(one.deleteSet))
  applyWithin(20, copy, Y.encodeStateAsUpdate(doc))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(deleted[0]!.clients.get(doc.clientID)).toHaveLength(1)
})

/** A database as it was before the history, and what brings it up to date. */
async function oldDatabase() {
  const folder = await mkdtemp(join(tmpdir(), "unitex-migrations-"))
  await cp(migrationsFolder, folder, { recursive: true })
  const path = join(folder, "meta", "_journal.json")
  const journal = JSON.parse(await readFile(path, "utf8")) as {
    entries: { tag: string }[]
  }
  const end = journal.entries.findIndex(
    ({ tag }) => tag === "0006_project_history"
  )
  journal.entries = journal.entries.slice(0, end)
  await writeFile(path, JSON.stringify(journal))
  const before = { migrationsFolder: folder }
  try {
    if (postgresUrl) {
      const { url, drop } = await createPostgresDatabase(postgresUrl)
      const client = new Client({ connectionString: url })
      await client.connect()
      const db: Database = drizzlePg(client, { schema })
      await migratePg(drizzlePg(client), before)
      return {
        db,
        async update() {
          await client.end()
          const { db, close } = await openDatabase(url)
          return { db, close: () => close().then(drop) }
        },
      }
    }
    const lite = new PGlite()
    const db = drizzle(lite, { schema })
    await migrate(db, before)
    return {
      db: db as Database,
      async update() {
        await migrate(db, { migrationsFolder })
        return { db: db as Database, close: () => lite.close() }
      },
    }
  } finally {
    await rm(folder, { recursive: true })
  }
}

test("projects from before keep their text and get a first part", async () => {
  const old = await oldDatabase()
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  Y.applyUpdate(doc, firstContent(""))
  const [file] = doc.getMap<Y.Map<Y.Text>>("files").values()
  const text = file!.get("text")!
  const states = [Y.encodeStateAsUpdate(doc)]
  for (const letter of "abcde") {
    text.insert(text.length, letter)
    states.push(Y.encodeStateAsUpdate(doc))
  }

  const created = "2026-12-01T10:00:00.000Z"
  const changed = "2026-12-20T10:00:00.000Z"
  const add = async (
    seq: number,
    state: Uint8Array | null,
    from: number
  ): Promise<ProjectId> => {
    const id = randomUUID()
    await old.db.execute(
      sql`insert into project (id, name, created_at, updated_at) values (${id}, 'Old', ${created}, ${changed})`
    )
    await old.db.execute(
      sql`insert into document (project_id, kind, seq, state) values (${id}, 'source', ${seq}, ${state})`
    )
    for (let i = from; i <= seq; i++) {
      await old.db.execute(
        sql`insert into document_update (project_id, kind, seq, update) values (${id}, 'source', ${i}, ${updates[i - 1]})`
      )
    }
    return id as string as ProjectId
  }
  const merged = await add(6, states[5]!, 7)
  const both = await add(6, states[3]!, 5)
  const onlyUpdates = await add(6, null, 1)
  const empty = randomUUID() as string as ProjectId
  await old.db.execute(
    sql`insert into project (id, name, created_at, updated_at) values (${empty}, 'New', ${created}, ${changed})`
  )

  const database = await old.update()
  const updated = await startServer({}, undefined, Promise.resolve(database))
  try {
    const { db } = updated
    const person = await updated.person("ann")
    const viewer = await updated.person("eve")
    for (const id of [merged, both, onlyUpdates, empty]) {
      await updated.addMember(id, person, "owner")
      await updated.addMember(id, viewer, "viewer")
    }
    const partsOf = async (who: Person, project: ProjectId) =>
      decodeHistoryParts(
        await who.client.getHistoryParts({ params: { project, after: 0 } })
      ).parts
    const start = Date.parse(created)
    const end = Date.parse(changed)
    const first = { first: 1, start, end, user: null }
    const rest = { seq: 6, start: end, end, user: null }
    expect(await partsOf(person, merged)).toMatchObject([{ ...first, seq: 6 }])
    expect(await partsOf(person, both)).toMatchObject([
      { ...first, seq: 4 },
      { ...rest, first: 5 },
    ])
    expect(await partsOf(person, onlyUpdates)).toMatchObject([
      { ...rest, first: 1 },
    ])
    expect(await partsOf(person, empty)).toEqual([])
    for (const id of [merged, both, onlyUpdates]) {
      const params = { project: id }
      const { completeSince } = await person.client.getHistory({ params })
      expect(completeSince).toEqual({ seq: 6, at: end })
    }
    expect(await partsIn(db, onlyUpdates)).toEqual([])

    const url = await updated.listen()
    for (const id of [merged, both, onlyUpdates]) {
      expect(replay(await partsOf(person, id)).get(6)).toBe("abcde")
      const client = connect(url, person, id)
      await client.saved()
      expect(client.text()).toBe("abcde")
      client.main().insert(5, "f")
      await client.saved()
      client.destroy()
      const parts = await partsOf(person, id)
      expect(parts.at(-1)).toMatchObject({ seq: 7, user: person.id })
      expect(textIn(parts.at(-1)!)).toBe("f")
      expect([...replay(parts).values()].at(-1)).toBe("abcdef")
      const seen = await partsOf(viewer, id)
      expect([...replay(seen).values()]).toEqual(["abcdef"])
    }
  } finally {
    await updated.close()
  }
})

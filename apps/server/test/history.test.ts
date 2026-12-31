import { randomUUID } from "node:crypto"
import { gunzipSync } from "node:zlib"

import { PGlite } from "@electric-sql/pglite"
import {
  hashContent,
  type ContentHash,
  type ProjectId,
  type VersionId,
} from "@unitex/project-model"
import { decodeHistoryParts } from "@unitex/server-api"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { createApp } from "../src/app.ts"
import { migrationsFolder, type Database } from "../src/database.ts"
import * as schema from "../src/schema.ts"
import {
  documentPart,
  documentUpdate,
  documentVersion,
  project,
  projectMember,
  user,
} from "../src/schema.ts"
import { cleanUp } from "../src/storage.ts"
import { compactDocument } from "../src/sync/documents.ts"
import { Room, type Member } from "../src/sync/room.ts"
import { createSync } from "../src/sync/sync.ts"
import { SAME_VISIT_MS } from "../src/sync/visits.ts"
import {
  documentIn,
  mainOf,
  partsIn,
  replay,
  sourceOf,
  textIn,
  updatesIn,
  writer,
} from "./history-helpers.ts"
import { Browser, startServer, type Person, type TestServer } from "./server.ts"
import {
  changesOf,
  connect,
  eventually,
  firstContent,
  newProject,
} from "./sync-client.ts"

let server: TestServer
let url: string
let ann: Person
let ben: Person
let eve: Person
const clients: ReturnType<typeof connect>[] = []

beforeAll(async () => {
  server = await startServer()
  url = await server.listen()
  ann = await server.person("ann")
  ben = await server.person("ben")
  eve = await server.person("eve")
})
afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function open(...args: Parameters<typeof connect>) {
  const client = connect(...args)
  clients.push(client)
  return client
}

const newVersion = () => randomUUID() as string as VersionId
const historyFor = async ({ client }: Person, project: ProjectId, after = 0) =>
  decodeHistoryParts(
    await client.getHistoryParts({ params: { project, after } })
  )
const partsFor = async (person: Person, project: ProjectId, after = 0) =>
  (await historyFor(person, project, after)).parts

async function shared(text = "") {
  const id = await newProject(ann, text)
  await server.addMember(id, ben, "editor")
  await server.addMember(id, eve, "viewer")
  return id
}

/** Someone who writes to a `Room` directly. */
const member = (person: Person) =>
  ({
    account: { id: person.id, name: "someone" },
    mayWrite: true,
    send: vi.fn(),
    close: vi.fn(),
  }) satisfies Member

test("authors and times survive merging and a restart", async () => {
  const start = Date.now()
  const id = await shared()
  const a = open(url, ann, id)
  const b = open(url, ben, id)
  await a.saved()
  await b.saved()
  for (let i = 0; i < 40; i++) {
    a.main().insert(0, "a")
    b.main().insert(b.main().length, "b")
    await Promise.all([a.saved(), b.saved()])
  }
  a.main().delete(0, 1)
  await a.saved()
  const text = a.text()
  a.destroy()
  b.destroy()
  await eventually(async () => {
    expect(await updatesIn(server.db, id)).toHaveLength(0)
  })

  // Another process on the same database.
  const sync = createSync(server)
  const app = createApp({ ...server, sync })
  const again = Object.assign(new Browser(app), { id: ann.id, email: "" })
  for (const [name, value] of ann.cookies) again.cookies.set(name, value)
  const parts = await partsFor(again, id)
  const { latest, people } = await again.client.getHistory({
    params: { project: id },
  })
  await sync.close()

  // Two people who type at once keep their own text.
  expect(new Set(parts.map((part) => part.user))).toEqual(
    new Set([ann.id, ben.id])
  )
  for (const part of parts) {
    expect(textIn(part)).toMatch(part.user === ann.id ? /^a+$/ : /^b+$/)
    expect(part.start).toBeGreaterThanOrEqual(start)
    expect(part.end).toBeLessThanOrEqual(Date.now())
  }
  expect(parts.at(-1)!.seq).toBe(latest)
  expect(replay(parts).get(latest)).toBe(text)
  expect(people).toEqual([
    { id: ann.id, name: "ann" },
    { id: ben.id, name: "ben" },
  ])
})

/**
 * A room that begins to merge while two edits wait in its queue. Answers once
 * that has reached the database, which does `then` with it.
 */
async function mergeWithQueue(
  id: ProjectId,
  then: (merge: () => Promise<unknown>) => Promise<unknown>
) {
  const { transaction } = server.db
  const [from, other] = [member(ann), member(ben)]
  const room = new Room({ db: server.db, key: sourceOf(id), onEnd() {} })
  room.enter(from)
  room.enter(other)
  await room.ready()
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.current))
  const large = changesOf(doc, () =>
    mainOf(doc).insert(0, "x".repeat(1100 * 1024))
  )
  const small = changesOf(doc, () => mainOf(doc).insert(0, "waits "))
  const later = changesOf(doc, () => mainOf(doc).insert(6, "later "))

  type Transaction = Parameters<typeof transaction>
  const run = (args: Transaction) => transaction.apply(server.db, args)
  let merging!: Promise<unknown>
  const spy = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce((...store) => run(store) as never)
    .mockImplementationOnce(
      (...merge) => (merging = then(() => run(merge))) as never
    )
  expect(room.apply(large, from)).toBe("applied")
  expect(room.apply(small, from)).toBe("applied")
  // The first store has only the large one, which then makes merging due.
  await eventually(() => expect(spy).toHaveBeenCalledTimes(1))
  expect(room.apply(later, from)).toBe("applied")
  await eventually(() => expect(spy).toHaveBeenCalledTimes(2))
  return { room, from, other, merging, doc }
}

test("what is merged from the queue is stored, and sent only then and once", async () => {
  const id = await shared()
  let merge!: () => void
  const { room, other, from, merging, doc } = await mergeWithQueue(
    id,
    async (run) => {
      await new Promise<void>((resolve) => (merge = resolve))
      return run()
    }
  )
  const stored = vi.fn()
  void room.stored().then(stored)
  // The large one was stored before.
  const before = other.send.mock.calls.length
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(other.send).toHaveBeenCalledTimes(before)
  expect(stored).not.toHaveBeenCalled()
  merge()
  await merging
  await eventually(() => expect(stored).toHaveBeenCalled())
  expect(other.send).toHaveBeenCalledTimes(before + 2)
  expect(from.send).not.toHaveBeenCalled()

  expect(await updatesIn(server.db, id)).toHaveLength(0)
  expect((await documentIn(server.db, id)).seq).toBe(4)
  const parts = await partsFor(ann, id)
  expect(replay(parts).get(4)).toBe(mainOf(doc).toString())
  // More is numbered after it.
  const more = changesOf(doc, () => mainOf(doc).insert(0, "more "))
  expect(room.apply(more, from)).toBe("applied")
  await room.stored()
  expect((await updatesIn(server.db, id)).map(({ seq }) => seq)).toEqual([5])
  room.leave(from)
  room.leave(other)
})

test.each(["before", "after"])(
  "a crash right %s merging is stored loses no edit from the history",
  async (when) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const id = await shared()
    const { from, other, doc } = await mergeWithQueue(id, async (run) => {
      if (when === "after") await run()
      throw new Error("The server is gone")
    })
    await eventually(() => expect(from.close).toHaveBeenCalled())
    // Nobody was told, so the client still has them, and sends them again.
    expect(other.send).toHaveBeenCalledTimes(1)

    const room = new Room({ db: server.db, key: sourceOf(id), onEnd() {} })
    room.enter(from)
    await room.ready()
    const missing = Y.encodeStateAsUpdate(
      doc,
      Y.encodeStateVector(room.current)
    )
    expect(room.apply(missing, from)).toBe("applied")
    const next = changesOf(doc, () => mainOf(doc).insert(12, "builds on it "))
    expect(room.apply(next, from)).toBe("applied")
    await room.stored()
    room.leave(from)

    const parts = await partsFor(ann, id)
    const text = [...replay(parts).values()].at(-1)!
    expect(text).toBe(mainOf(doc).toString())
    expect(text).toMatch(/^waits later builds on it x/)
  }
)

test("an edit that lacks others is only recorded once they are there", async () => {
  const id = await shared("Hello")
  const from = member(ann)
  const room = new Room({ db: server.db, key: sourceOf(id), onEnd() {} })
  room.enter(from)
  await room.ready()
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.current))
  const vector = Y.encodeStateVector(doc)
  mainOf(doc).insert(5, " offline")
  const second = changesOf(doc, () => {
    mainOf(doc).insert(0, "Then: ")
    mainOf(doc).delete(6, 5)
  })
  expect(room.apply(second, from)).toBe("incomplete")
  await room.stored()
  replay(await partsFor(ann, id))
  expect(room.apply(Y.encodeStateAsUpdate(doc, vector), from)).toBe("applied")
  await room.stored()
  room.leave(from)
  const texts = [...replay(await partsFor(ann, id)).values()]
  expect(texts.at(-1)).toBe("Then:  offline")
})

test("gives what came after a number, with whole windows", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  await server.addMember(id, ben, "editor")
  const log = writer(server.db, id)
  const minute = 60_000
  const start = Date.now() - 100 * minute
  log.start(ann.id, start)
  for (let i = 1; i < 6; i++) {
    log.edit(ann.id, start + i * minute, (text) => text.insert(0, "a"))
  }
  for (let i = 0; i < 4; i++) {
    log.edit(ben.id, start + (30 + i) * minute, (text) => text.insert(0, "b"))
  }
  await log.merge()
  for (let i = 0; i < 3; i++) {
    log.edit(ann.id, start + (60 + i) * minute, (text) => text.insert(0, "c"))
  }
  await log.store()

  const rangesOf = async (after: number) =>
    (await partsFor(ann, id, after)).map(({ first, seq }) => [first, seq])
  expect(await rangesOf(0)).toEqual([
    [1, 6],
    [7, 10],
    [11, 13],
  ])
  expect(await rangesOf(6)).toEqual([
    [7, 10],
    [11, 13],
  ])
  expect(await rangesOf(8)).toEqual([
    [7, 10],
    [11, 13],
  ])
  expect(await rangesOf(11)).toEqual([[12, 13]])
  expect(await rangesOf(13)).toEqual([])
  expect(await rangesOf(99)).toEqual([])
  for (const [seq, text] of replay(await partsFor(ann, id))) {
    expect(text).toBe(log.texts.get(seq))
  }

  const name = (seq: number | null) =>
    ann.client.nameVersion({
      params: { project: id, version: newVersion() },
      body: { name: "Draft", seq },
    })
  // The end of its window, unless that is still known in detail.
  expect((await name(3)).seq).toBe(6)
  expect((await name(12)).seq).toBe(12)
  expect((await name(null)).seq).toBe(13)
  await expect(name(14)).rejects.toMatchObject({ code: "invalid-request" })
  await log.merge()
  expect(await rangesOf(10)).toEqual([
    [11, 12],
    [13, 13],
  ])
})

test("a project without content has an empty history", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const params = { project: id }
  expect(await partsFor(ann, id)).toEqual([])
  expect(await ann.client.getHistory({ params })).toEqual({
    latest: 0,
    versions: [],
    people: [],
    lastVisit: null,
    changedBy: [],
    completeSince: { seq: 0, at: null },
  })
  await expect(
    ann.client.nameVersion({
      params: { ...params, version: newVersion() },
      body: { name: "Draft", seq: null },
    })
  ).rejects.toMatchObject({ code: "invalid-request" })
  await server.addMember(id, eve, "viewer")
  expect(await partsFor(eve, id)).toEqual([])
})

test("versions can be named, renamed and deleted", async () => {
  const project = await shared("Hello")
  const id = newVersion()
  const params = { project, version: id }
  const made = await ben.client.nameVersion({
    params,
    body: { name: " Draft ", seq: null },
  })
  expect(made).toMatchObject({ id, seq: 1, name: "Draft", createdBy: ben.id })
  // As when the answer got lost. The first one counts.
  const again = await ann.client.nameVersion({
    params,
    body: { name: "Other", seq: 1 },
  })
  expect(again).toEqual(made)
  const listed = async () =>
    (await ann.client.getHistory({ params })).versions.map(({ name }) => name)
  expect(await listed()).toEqual(["Draft"])

  await ann.client.renameVersion({ params, body: { name: "Final" } })
  expect(await listed()).toEqual(["Final"])
  for (const name of ["", " ", "\u200b", "a\nb", "x".repeat(201)]) {
    await expect(
      ann.client.renameVersion({ params, body: { name } })
    ).rejects.toMatchObject({ code: "invalid-request" })
  }
  // The same ID in another project is another version.
  const other = await newProject(ann)
  await expect(
    ann.client.renameVersion({
      params: { project: other, version: id },
      body: { name: "Taken" },
    })
  ).rejects.toMatchObject({ code: "not-found" })
  await ann.client.nameVersion({
    params: { project: other, version: id },
    body: { name: "Mine", seq: null },
  })
  await ann.client.deleteVersion({ params })
  await ann.client.deleteVersion({ params })
  expect(await listed()).toEqual([])
  expect(
    (await ann.client.getHistory({ params: { project: other } })).versions
  ).toHaveLength(1)
})

test("a project has at most 200 named versions", async () => {
  const project = await shared("Hello")
  await server.db.insert(documentVersion).values(
    Array.from({ length: 199 }, (_, i) => ({
      ...{ projectId: project, kind: "source" as const },
      ...{ id: randomUUID(), seq: 1, name: `Version ${i}` },
      createdAt: new Date(),
    }))
  )
  const name = (id: VersionId) =>
    ann.client.nameVersion({
      params: { project, version: id },
      body: { name: "Draft", seq: null },
    })
  // Two at once cannot both be the last.
  const results = await Promise.allSettled([
    name(newVersion()),
    name(newVersion()),
  ])
  expect(results.map(({ status }) => status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ])
  await expect(name(newVersion())).rejects.toMatchObject({ code: "too-large" })
})

test("naming the present waits for edits that are being stored", async () => {
  const id = await shared("Hello")
  const a = open(url, ann, id)
  await a.saved()
  const { transaction } = server.db
  let store!: () => void
  const storing = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (store = resolve))
      return transaction.apply(server.db, args)
    })
  a.main().insert(0, "x")
  await eventually(() => expect(storing).toHaveBeenCalled())
  const naming = ann.client.nameVersion({
    params: { project: id, version: newVersion() },
    body: { name: "Draft", seq: null },
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  store()
  const { seq } = await naming
  expect(replay(await partsFor(ann, id)).get(seq)).toBe("xHello")
})

test("a project that is deleted while it is stored is not found", async () => {
  const id = await shared("Hello")
  const a = open(url, ann, id)
  await a.saved()
  const { transaction } = server.db
  let store!: () => void
  const storing = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (store = resolve))
      return transaction.apply(server.db, args)
    })
  a.main().insert(0, "x")
  await eventually(() => expect(storing).toHaveBeenCalled())
  const naming = ann.client.nameVersion({
    params: { project: id, version: newVersion() },
    body: { name: "Draft", seq: null },
  })
  const result = expect(naming).rejects.toMatchObject({ code: "not-found" })
  await new Promise((resolve) => setTimeout(resolve, 100))
  await server.db.delete(project).where(eq(project.id, id))
  store()
  await result
})

test("viewers get what the versions had, and nothing else", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  await server.addMember(id, ben, "editor")
  await server.addMember(id, eve, "viewer")
  const log = writer(server.db, id)
  const start = Date.now() - 1000 * 60_000
  log.start(ann.id, start)
  const type = (minute: number, insert: string, remove = 0) => {
    const who = minute % 2 ? ann : ben
    log.edit(who.id, start + minute * 60_000, (text) => {
      text.delete(0, remove)
      if (insert) text.insert(0, insert)
    })
  }
  type(1, "secret one")
  type(2, "", 10)
  type(3, "named text")
  await log.merge()
  const { seq } = await ann.client.nameVersion({
    params: { project: id, version: newVersion() },
    body: { name: "Draft", seq: null },
  })
  type(20, "secret two", 10)
  await log.merge()
  type(40, "secret three")
  type(41, "now", 22)
  await log.store()

  const bytes = await eve.client.getHistoryParts({
    params: { project: id, after: 3 },
  })
  const said = new TextDecoder().decode(bytes)
  expect(said).not.toContain("secret")
  for (const { id: account } of [ann, ben]) expect(said).not.toContain(account)
  const { summary: viewerSummary, parts } = decodeHistoryParts(bytes)
  expect(parts.map(({ update: _, ...part }) => part)).toEqual([
    { first: 1, seq, start: 0, end: 0, user: null },
    { first: seq + 1, seq: log.seq, start: 0, end: 0, user: null },
  ])
  expect(Object.fromEntries(replay(parts))).toEqual({
    [seq]: "named text",
    [log.seq]: "now",
  })

  const params = { project: id }
  const history = await eve.client.getHistory({ params })
  expect(viewerSummary).toEqual(history)
  expect(history).toMatchObject({
    latest: log.seq,
    versions: [{ name: "Draft", seq, createdBy: null }],
    people: [],
    lastVisit: null,
    changedBy: [],
    completeSince: null,
  })
  // The next time they are the same, until something changes.
  expect(await partsFor(eve, id)).toEqual(parts)
  type(42, "later ")
  await log.store()
  expect([...replay(await partsFor(eve, id)).values()].at(-1)).toBe("later now")

  // A version that is gone is no longer there for them.
  await ann.client.deleteVersion({
    params: { ...params, version: history.versions[0]!.id },
  })
  expect(replay(await partsFor(eve, id)).size).toBe(1)
  expect(
    new TextDecoder().decode(
      await eve.client.getHistoryParts({ params: { ...params, after: 0 } })
    )
  ).not.toContain("named text")
})

test("tells people who changed something since their last visit", async () => {
  const id = await shared("Hello")
  const params = { project: id }
  const historyOf = async (person: Person) => {
    await server.sync.settled()
    const { lastVisit, changedBy } = await person.client.getHistory({ params })
    return { lastVisit, changedBy }
  }
  const none = { lastVisit: null, changedBy: [] }
  const visit = async (text: string) => {
    const client = open(url, ann, id)
    await client.saved()
    client.main().insert(0, text)
    await client.saved()
    return client
  }
  const leave = async (client: ReturnType<typeof connect>) => {
    client.destroy()
    await eventually(async () => {
      await server.sync.settled()
      const rows = await server.db
        .select()
        .from(projectMember)
        .where(eq(projectMember.projectId, id))
      const row = rows.find(({ userId }) => userId === ann.id)!
      expect(row.leftAt).not.toBeNull()
    })
  }
  /** As if everything had happened earlier. */
  const wait = async (ms: number) => {
    const rows = await server.db
      .select()
      .from(projectMember)
      .where(eq(projectMember.projectId, id))
    const { leftAt } = rows.find(({ userId }) => userId === ann.id)!
    const earlier = new Date(leftAt!.getTime() - ms)
    await server.db
      .update(projectMember)
      .set({ leftAt: earlier })
      .where(eq(projectMember.projectId, id))
    return earlier.getTime()
  }

  const first = await visit("1")
  expect(await historyOf(ann)).toEqual(none)
  // One of two windows does not end it.
  const second = await visit("2")
  first.destroy()
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await historyOf(ann)).toEqual(none)
  await leave(second)
  const { seq } = await documentIn(server.db, id)

  const b = open(url, ben, id)
  await b.saved()
  b.main().insert(0, "ben ")
  await b.saved()
  // Coming back soon goes on with the first visit.
  await wait(SAME_VISIT_MS - 60_000)
  expect(await historyOf(ann)).toEqual(none)
  const back = await visit("3")
  expect(await historyOf(ann)).toEqual(none)
  await leave(back)
  const { seq: later } = await documentIn(server.db, id)
  expect(later).toBeGreaterThan(seq)

  b.main().insert(0, "again ")
  await b.saved()
  const at = await wait(SAME_VISIT_MS + 60_000)
  const news = { lastVisit: { seq: later, at }, changedBy: [ben.id] }
  // The same before the connection and after it.
  expect(await historyOf(ann)).toEqual(news)
  const next = await visit("4")
  expect(await historyOf(ann)).toEqual(news)
  await leave(next)
  expect(await historyOf(ann)).toEqual(news)
  expect((await historyOf(ben)).lastVisit).toBeNull()
  expect(await historyOf(eve)).toEqual(none)
})

test("what someone wrote stays when their account is deleted", async () => {
  const id = await shared()
  const cat = await server.person("cat")
  await server.addMember(id, cat, "editor")
  const c = open(url, cat, id)
  await c.saved()
  c.main().insert(0, "from cat")
  await c.saved()
  await cat.client.nameVersion({
    params: { project: id, version: newVersion() },
    body: { name: "Draft", seq: null },
  })
  c.destroy()
  await cat.client.leaveProject({ params: { project: id } })
  const { client } = ann
  const people = async () =>
    (await client.getHistory({ params: { project: id } })).people
  expect(await people()).toContainEqual({ id: cat.id, name: "cat" })
  await server.sync.settled()
  await server.db.delete(user).where(eq(user.id, cat.id))

  expect(await people()).toEqual([{ id: ann.id, name: "ann" }])
  const check = async () => {
    const parts = await partsFor(ann, id)
    expect(parts.find((part) => textIn(part) === "from cat")!.user).toBeNull()
  }
  await check()
  const { versions } = await client.getHistory({ params: { project: id } })
  expect(versions).toMatchObject([{ createdBy: null }])
  const updates = await updatesIn(server.db, id)
  if (updates.length) {
    const { seq } = updates.at(-1)!
    const doc = new Y.Doc()
    for (const { update } of updates) Y.applyUpdate(doc, update)
    await compactDocument(server.db, sourceOf(id), {
      seq,
      state: Y.encodeStateAsUpdate(doc),
      updates: updates.map(({ at, userId, ...row }) => ({
        ...row,
        at: at.getTime(),
        user: userId,
      })),
      touch: false,
    })
  }
  expect((await partsIn(server.db, id)).length).toBeGreaterThan(0)
  await check()
})

test("an old picture outlives the clean-up, and the history the project not", async () => {
  const content = new TextEncoder().encode("an old picture")
  const hash = await hashContent(content)
  const lost = await server.blobs.put(new TextEncoder().encode("unused"))
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const params = { project: id }
  await ann.client.uploadFile({ params: { ...params, hash }, body: content })
  await ann.client.fillProject({
    params,
    body: firstContent("", [
      { path: "a.png", blob: { hash, size: content.length } },
    ]),
  })
  const a = open(url, ann, id)
  await a.saved()
  const picture = a.project().fileAt("a.png")!
  a.project().deleteFile(picture.id)
  await a.saved()
  expect(a.project().fileAt("a.png")).toBeNull()
  a.destroy()

  const survives = async () => {
    expect(await server.sync.filesOf(id)).toEqual(new Set([hash]))
    await cleanUp(server.db, server.blobs, Date.now() + 60_000)
    expect(await server.blobs.has(lost as ContentHash)).toBe(false)
    expect(
      await ann.client.downloadFile({ params: { ...params, hash } })
    ).toEqual(content)
  }
  await survives()
  // Also when it is no longer in the updates.
  const updates = await updatesIn(server.db, id)
  const doc = new Y.Doc()
  for (const { update } of updates) Y.applyUpdate(doc, update)
  await compactDocument(server.db, sourceOf(id), {
    seq: updates.at(-1)!.seq,
    state: Y.encodeStateAsUpdate(doc),
    updates: updates.map(({ at, userId, ...row }) => ({
      ...row,
      at: at.getTime(),
      user: userId,
    })),
    touch: false,
  })
  await survives()

  await ann.client.nameVersion({
    params: { ...params, version: newVersion() },
    body: { name: "Draft", seq: null },
  })
  await ann.client.deleteProject({ params })
  for (const table of [documentPart, documentUpdate, documentVersion]) {
    const left = await server.db.$count(table, eq(table.projectId, id))
    expect(left).toBe(0)
  }
  await cleanUp(server.db, server.blobs, Date.now() + 60_000)
  expect(await server.blobs.has(hash)).toBe(false)
})

test("summary and parts belong together while editing and naming", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  await server.addMember(id, ben, "editor")
  const log = writer(server.db, id)
  const base = Date.now() - 10 * 60_000
  log.start(ann.id, base)
  await log.store()

  const reads = Array.from({ length: 8 }, async (_, i) => {
    await new Promise((resolve) => setTimeout(resolve, i * 5))
    return historyFor(ann, id, 0)
  })
  const writes = (async () => {
    for (let i = 1; i <= 6; i++) {
      log.edit(ben.id, base + i * 1000, (text) => text.insert(0, `w${i} `))
      await log.store()
      if (i === 3) {
        await ann.client.nameVersion({
          params: { project: id, version: newVersion() },
          body: { name: `v${i}`, seq: null },
        })
      }
      if (i === 5) await log.merge()
    }
  })()

  const [answers] = await Promise.all([Promise.all(reads), writes])
  for (const { summary, parts } of answers) {
    expect(parts.at(-1)?.seq ?? 0).toBe(summary.latest)
    const texts = replay(parts)
    for (const version of summary.versions) {
      expect(texts.has(version.seq)).toBe(true)
    }
  }
})

test("asking again with nothing new returns a small answer with no parts", async () => {
  const id = await shared("Hello world")
  const first = await historyFor(ann, id, 0)
  expect(first.summary.latest).toBeGreaterThan(0)
  expect(first.parts.length).toBeGreaterThan(0)

  const bytes = await ann.client.getHistoryParts({
    params: { project: id, after: first.summary.latest },
  })
  expect(bytes.length).toBeLessThan(500)
  const second = decodeHistoryParts(bytes)
  expect(second.summary).toEqual(first.summary)
  expect(second.parts).toEqual([])
})

test("compresses history parts with gzip when accepted, and sends raw otherwise", async () => {
  const id = await shared("Repeated text. ".repeat(400))
  const httpUrl = url.replace("ws", "http")
  const cookie = [...ann.cookies].map((pair) => pair.join("=")).join("; ")
  const endpoint = `${httpUrl}/api/v1/projects/${id}/history/parts/0`

  // Raw (no gzip)
  const rawResponse = await fetch(endpoint, {
    headers: { cookie, "accept-encoding": "identity" },
  })
  expect(rawResponse.status).toBe(200)
  expect(rawResponse.headers.get("content-encoding")).toBeNull()
  expect(rawResponse.headers.get("vary")).toContain("accept-encoding")
  const rawBytes = new Uint8Array(await rawResponse.arrayBuffer())
  expect(rawResponse.headers.get("content-length")).toBe(
    String(rawBytes.length)
  )

  // Gzip disabled via q=0
  const q0Response = await fetch(endpoint, {
    headers: { cookie, "accept-encoding": "gzip;q=0" },
  })
  expect(q0Response.headers.get("content-encoding")).toBeNull()

  // Gzip accepted (direct app.fetch so we inspect the compressed wire bytes)
  const compressedResponse = await ann.fetch(
    `/api/v1/projects/${id}/history/parts/0`,
    { headers: { "accept-encoding": "br, gzip;q=0.8" } }
  )
  expect(compressedResponse.status).toBe(200)
  expect(compressedResponse.headers.get("content-encoding")).toBe("gzip")
  expect(compressedResponse.headers.get("content-length")).toBeNull()
  expect(compressedResponse.headers.get("vary")).toContain("accept-encoding")
  const compressedBytes = new Uint8Array(await compressedResponse.arrayBuffer())
  expect(compressedBytes.length).toBeLessThan(rawBytes.length)
  expect(decodeHistoryParts(gunzipSync(compressedBytes))).toEqual(
    decodeHistoryParts(rawBytes)
  )
})

test("losing edit access or project access restricts or denies history parts", async () => {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  await server.addMember(id, ben, "editor")
  const log = writer(server.db, id)
  const base = Date.now() - 60_000
  log.start(ann.id, base)
  log.edit(ann.id, base + 1000, (text) => text.insert(0, "secret "))
  log.edit(ann.id, base + 2000, (text) => text.delete(0, 7))
  await log.merge()

  const asEditor = await historyFor(ben, id, 0)
  expect(asEditor.summary.completeSince).not.toBeNull()

  await ann.client.changeRole({
    params: { project: id, user: ben.id },
    body: { role: "viewer" },
  })
  const asViewerBytes = await ben.client.getHistoryParts({
    params: { project: id, after: 0 },
  })
  expect(new TextDecoder().decode(asViewerBytes)).not.toContain("secret")
  const asViewer = decodeHistoryParts(asViewerBytes)
  expect(asViewer.summary.completeSince).toBeNull()
  expect(asViewer.summary.people).toEqual([])
  expect(asViewer.parts.every((p) => p.user === null && p.start === 0)).toBe(
    true
  )

  await ann.client.removeMember({ params: { project: id, user: ben.id } })
  await expect(
    ben.client.getHistoryParts({ params: { project: id, after: 0 } })
  ).rejects.toMatchObject({ code: "not-found" })
})

test("a small project needs at most 5 database round trips after the session check", async () => {
  const lite = new PGlite()
  type QueryFn = (...args: unknown[]) => Promise<unknown>
  type Queryable = { query: QueryFn; exec: QueryFn }
  let count = 0
  let tracking = false
  const wrap = (obj: Queryable) => {
    const q = obj.query.bind(obj)
    obj.query = async (...args: unknown[]) => {
      if (tracking) count++
      return q(...args)
    }
    const e = obj.exec.bind(obj)
    obj.exec = async (...args: unknown[]) => {
      if (tracking) count++
      return e(...args)
    }
  }
  wrap(lite as unknown as Queryable)
  const origTx = lite.transaction.bind(lite)
  ;(
    lite as unknown as {
      transaction: (cb: (tx: Queryable) => Promise<unknown>) => Promise<unknown>
    }
  ).transaction = async (cb) =>
    origTx(async (tx) => {
      if (tracking) count++ // BEGIN
      wrap(tx as unknown as Queryable)
      const res = await cb(tx as unknown as Queryable)
      if (tracking) count++ // COMMIT
      return res
    })

  const pgliteDb = drizzle(lite, { schema })
  await migrate(pgliteDb, { migrationsFolder })
  const db = pgliteDb as Database
  const trackedServer = await startServer(
    {},
    async () => null,
    Promise.resolve({ db, close: () => lite.close() })
  )
  try {
    const owner = await trackedServer.person("Owner")
    const reader = await trackedServer.person("Reader")
    const { id } = await owner.client.createProject({ body: { name: "Small" } })
    await trackedServer.addMember(id, reader, "viewer")
    const log = writer(db, id)
    const base = Date.now() - 60_000
    log.start(owner.id, base)
    for (let i = 1; i <= 10; i++) {
      log.edit(owner.id, base + i * 1000, (t) => t.insert(0, `e${i} `))
    }
    await log.merge()
    await db
      .update(projectMember)
      .set({ lastVisitAt: new Date(base), lastVisitSeq: 5 })
      .where(eq(projectMember.projectId, id))

    const measure = async (fn: () => Promise<unknown>) => {
      count = 0
      tracking = true
      try {
        await fn()
        return count
      } finally {
        tracking = false
      }
    }

    // 2 Better Auth session queries + at most 5 queries after session check = 7
    const maxRoundTrips = 2 + 5
    expect(
      await measure(() => owner.client.getHistory({ params: { project: id } }))
    ).toBeLessThanOrEqual(maxRoundTrips)
    expect(
      await measure(() =>
        owner.client.getHistoryParts({ params: { project: id, after: 0 } })
      )
    ).toBeLessThanOrEqual(maxRoundTrips)
    expect(
      await measure(() =>
        owner.client.getHistoryParts({ params: { project: id, after: 11 } })
      )
    ).toBeLessThanOrEqual(maxRoundTrips)
    expect(
      await measure(() => reader.client.getHistory({ params: { project: id } }))
    ).toBeLessThanOrEqual(maxRoundTrips)
    expect(
      await measure(() =>
        reader.client.getHistoryParts({ params: { project: id, after: 0 } })
      )
    ).toBeLessThanOrEqual(maxRoundTrips)
  } finally {
    await trackedServer.close()
  }
})

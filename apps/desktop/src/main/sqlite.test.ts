import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import type {
  ProjectStorage,
  ProjectId,
  VersionId,
} from "@unitex/project-model"
import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
  TEST_HISTORY_BYTES,
  textsOf,
} from "@unitex/project-model/contract"
import { afterEach, describe, expect, test } from "vitest"
import * as Y from "yjs"

import { requests, chunkSize } from "../messages.ts"
import { desktopStorage } from "../storage.ts"
import { open, sqlite } from "./sqlite.ts"

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})
function fresh() {
  const folder = mkdtempSync(join(tmpdir(), "unitex-sql-"))
  cleanup.push(() => rmSync(folder, { recursive: true }))
  return join(folder, "projects.sqlite")
}
function bridge(file: string) {
  const db = sqlite(file, { maxHistoryBytes: TEST_HISTORY_BYTES })
  cleanup.push(db.close)
  return {
    storage: async (input: unknown) =>
      requests.storage.output.parse(
        structuredClone(
          db.request(requests.storage.input.parse(structuredClone(input)))
        )
      ),
  }
}

function harness<K extends keyof ProjectStorage>(key: K) {
  let file: string
  return {
    open: async () => desktopStorage(bridge((file = fresh())))[key],
    reopen: async () => desktopStorage(bridge(file))[key],
    damage: async (_: ProjectStorage[K], hash: string) => {
      using db = new DatabaseSync(file)
      db.prepare("UPDATE blobs SET data=x'00' WHERE hash=?").run(hash)
    },
  }
}

describe.each([
  ["projects", projectListContract(harness("projects"))],
  ["documents", documentStoreContract(harness("documents"))],
  ["blobs", blobStoreContract(harness("blobs"))],
])("SQLite through the bridge: %s", (_, cases) => {
  for (const { name, run } of cases) test(name, run)
})

test("waits for the disk before it confirms a change", () => {
  using db = open(fresh())
  const value = (name: string) => db.prepare(`PRAGMA ${name}`).get()?.[name]
  expect(value("journal_mode")).toBe("wal")
  // FULL. With NORMAL, a power cut could lose confirmed changes.
  expect(value("synchronous")).toBe(2)
  expect(value("fullfsync")).toBe(1)
})

test("leaves empty, damaged and newer files alone", async () => {
  for (const bytes of ["", "not SQLite", null]) {
    const file = fresh()
    if (bytes === null) {
      using db = new DatabaseSync(file)
      db.exec("PRAGMA user_version=3")
    } else writeFileSync(file, bytes)
    const before = readFileSync(file)
    await expect(desktopStorage(bridge(file)).projects.list()).rejects.toThrow(
      bytes === null ? "newer" : "damaged"
    )
    expect(readFileSync(file)).toEqual(before)
  }
})

test("leaves the unfinished log of a newer app alone", async () => {
  const file = fresh()
  const newer = fresh()
  using db = new DatabaseSync(newer)
  db.exec("PRAGMA journal_mode=WAL; PRAGMA user_version=3")
  // As after a crash: closing it would empty the log.
  for (const end of ["", "-wal"]) copyFileSync(newer + end, file + end)
  const log = readFileSync(file + "-wal")
  expect(log.length).toBeGreaterThan(0)
  await expect(desktopStorage(bridge(file)).projects.list()).rejects.toThrow(
    "newer"
  )
  expect(readFileSync(file + "-wal")).toEqual(log)
})

/** A database as version 1 of the app made it, with one project. */
function createVersion1(file: string, id: ProjectId) {
  using db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE projects(id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT;
    CREATE TABLE updates(cursor INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, data BLOB NOT NULL) STRICT;
    CREATE INDEX byProject ON updates(project,cursor);
    CREATE TABLE versions(project TEXT, id TEXT, created INTEGER NOT NULL, record TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(project,id)) STRICT;
    CREATE TABLE blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL, storedAt INTEGER NOT NULL) STRICT;
    PRAGMA user_version=1;
  `)
  const record = { id, name: "paper", createdAt: 1, updatedAt: 2000 }
  db.prepare("INSERT INTO projects VALUES(?,?)").run(id, JSON.stringify(record))
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  doc.getText().insert(0, "Hello old world")
  doc.getText().delete(5, 4)
  doc.getText().insert(11, "!")
  const insert = db.prepare("INSERT INTO updates(project,data) VALUES(?,?)")
  for (const update of updates) insert.run(id, update)
  return { record, doc }
}

test("opens a database from before the history", async () => {
  const file = fresh()
  const id = crypto.randomUUID() as ProjectId
  const { record, doc } = createVersion1(file, id)
  const { projects, documents } = desktopStorage(bridge(file))
  expect(await projects.list()).toEqual([record])
  const { updates, cursor } = await documents.load(id)
  expect([updates.length, cursor]).toEqual([3, 3])

  const time = { start: 2000, end: 2000, user: null }
  const first = { first: 1, seq: 3, ...time }
  const before = await documents.loadHistory(id)
  expect(before).toMatchObject({ parts: [first], completeSince: 3 })
  expect(textsOf(before.parts)).toEqual({ 3: "Hello world!" })
  const version = { id: crypto.randomUUID() as VersionId, name: "x", seq: 2 }
  expect((await documents.nameVersion(id, version)).seq).toBe(3)

  // The project changes before anything is compacted.
  const vector = Y.encodeStateVector(doc)
  doc.getText().insert(0, "> ")
  await documents.append(id, Y.encodeStateAsUpdate(doc, vector))
  await projects.put({ ...record, updatedAt: 9000 })
  const state = Y.encodeStateAsUpdate(doc)
  await documents.compact(id, 4, state, "history")
  for (const opened of [documents, desktopStorage(bridge(file)).documents]) {
    const { parts, versions } = await opened.loadHistory(id)
    expect(parts).toMatchObject([first, { first: 4, seq: 4 }])
    expect(textsOf(parts)).toEqual({ 3: "Hello world!", 4: "> Hello world!" })
    expect(versions).toHaveLength(1)
    expect((await opened.load(id)).updates).toHaveLength(1)
  }
  using db = open(file)
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(2)
})

test("opens an old database whose records lack a time", async () => {
  const file = fresh()
  const id = crypto.randomUUID() as ProjectId
  createVersion1(file, id)
  {
    using db = new DatabaseSync(file)
    const put = db.prepare("INSERT OR REPLACE INTO projects VALUES(?,?)")
    put.run(id, JSON.stringify({ id, name: "paper" }))
    put.run("null", "null")
    put.run("text", JSON.stringify({ updatedAt: "today" }))
    put.run("broken", "{")
  }
  const { documents } = desktopStorage(bridge(file))
  const { parts } = await documents.loadHistory(id)
  expect(parts).toMatchObject([{ start: 0, end: 0 }])
  expect(textsOf(parts)).toEqual({ 3: "Hello world!" })
})

test("leaves an old database as it was if the upgrade fails", async () => {
  const file = fresh()
  const id = crypto.randomUUID() as ProjectId
  const { record } = createVersion1(file, id)
  {
    using db = new DatabaseSync(file)
    db.exec("CREATE TABLE parts(x)")
  }
  await expect(desktopStorage(bridge(file)).projects.list()).rejects.toThrow()
  {
    using db = new DatabaseSync(file)
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(1)
    db.exec("DROP TABLE parts")
  }
  const { projects, documents } = desktopStorage(bridge(file))
  expect(await projects.list()).toEqual([record])
  expect((await documents.load(id)).updates).toHaveLength(3)
})

test("notices a damaged page when it opens", async () => {
  const file = fresh()
  const db = sqlite(file)
  for (let i = 0; i < 50; i++) {
    const data = new Uint8Array(4000).fill(i)
    db.request({ op: "putBlob", data })
  }
  db.close()
  const bytes = readFileSync(file)
  bytes.fill(0xff, bytes.length - 3 * 4096, bytes.length - 2 * 4096)
  writeFileSync(file, bytes)
  await expect(desktopStorage(bridge(file)).projects.list()).rejects.toThrow(
    "damaged"
  )
})

test("hands over a large edit at once, even while a file is stored", async () => {
  const project = crypto.randomUUID() as ProjectId
  const { storage } = bridge(fresh())
  const sent: string[] = []
  const { blobs, documents } = desktopStorage({
    storage: async (request) => {
      sent.push(request.op)
      return storage(request)
    },
  })
  const file = new Uint8Array(3 * chunkSize).fill(1)
  const edit = new Uint8Array(2 * chunkSize + 1).fill(2)
  const stored = blobs.put(file)
  await expect.poll(() => sent).toContain("upload")
  sent.length = 0
  const saved = documents.append(project, edit)
  // Nothing after this line may be needed: the page may be gone.
  expect(sent).toEqual(["upload", "upload", "upload", "append"])
  const [hash] = await Promise.all([stored, saved])
  expect(await blobs.get(hash)).toEqual(file)
  expect((await documents.load(project)).updates).toEqual([edit])
})

test("forgets transfers of pages that ended", async () => {
  const { storage } = bridge(fresh())
  const start = async () => {
    const token = crypto.randomUUID()
    const chunk = Uint8Array.of(1)
    await storage({ op: "upload", token, offset: 0, chunk })
    return { op: "putBlob", data: { token, size: 1 } }
  }
  const first = await start()
  const others = [await start(), await start(), await start()]
  expect(await storage(first)).toEqual({ error: "failed" })
  for (const other of others)
    expect(await storage(other)).toHaveProperty("value")
})

test("rejects paths, SQL, oversized buffers and incomplete uploads", async () => {
  const { storage } = bridge(fresh())
  for (const input of [
    { op: "load", project: "../file" },
    { op: "projects", sql: "SELECT 1" },
    { op: "putBlob", data: new Uint8Array(chunkSize + 1) },
  ]) {
    await expect(storage(input)).rejects.toThrow()
  }
  const token = crypto.randomUUID()
  await storage({ op: "upload", token, offset: 0, chunk: Uint8Array.of(42) })
  expect(await storage({ op: "putBlob", data: { token, size: 2 } })).toEqual({
    error: "failed",
  })
  expect(await storage({ op: "blobs" })).toEqual({ value: [] })
})

test("keeps large transfers apart", async () => {
  const storage = desktopStorage(bridge(fresh()))
  const id = crypto.randomUUID() as ProjectId
  const record = { id, name: "paper", createdAt: 1, updatedAt: 2 }
  const large = (last: number) => {
    const bytes = new Uint8Array(chunkSize + 3)
    bytes[chunkSize] = last
    return bytes
  }
  await storage.projects.put(record)
  await storage.documents.append(id, large(42))
  const [document, hash, project] = await Promise.all([
    storage.documents.load(id),
    storage.blobs.put(large(43)),
    storage.projects.get(id),
  ])
  expect(project).toEqual(record)
  expect(document.updates).toEqual([large(42)])
  expect(await storage.blobs.get(hash)).toEqual(large(43))
})

test("answers several windows with large histories at once", async () => {
  const { storage } = bridge(fresh())
  const windows = Array.from({ length: 3 }, () => desktopStorage({ storage }))
  const ids = windows.map(() => crypto.randomUUID() as ProjectId)
  const text = (i: number) => String(i).repeat(chunkSize + 50_000)
  for (const [i, { documents }] of windows.entries()) {
    const doc = new Y.Doc()
    doc.getText().insert(0, text(i))
    await documents.append(ids[i]!, Y.encodeStateAsUpdate(doc))
  }
  // These ended in the middle, and do not take the place of the others.
  const left = []
  for (let i = 0; i < 20; i++)
    left.push(await storage({ op: "history", project: ids[0], after: 0 }))
  const histories = await Promise.all(
    windows.map(({ documents }, i) => documents.loadHistory(ids[i]!))
  )
  for (const [i, { parts }] of histories.entries())
    expect(Object.values(textsOf(parts))[0] === text(i)).toBe(true)
  const [oldest] = left as { value: { data: { token: string } } }[]
  const { token } = oldest!.value.data
  expect(await storage({ op: "download", token, offset: 0 })).toEqual({
    error: "failed",
  })
})

test("maps a full disk to the workspace's existing quota failure", async () => {
  const storage = desktopStorage({ storage: async () => ({ error: "full" }) })
  await expect(storage.projects.list()).rejects.toBeInstanceOf(DOMException)
  await expect(storage.projects.list()).rejects.toMatchObject({
    name: "QuotaExceededError",
  })
})

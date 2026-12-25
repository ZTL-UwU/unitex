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

import type { ProjectStorage, ProjectId } from "@unitex/project-model"
import {
  blobStoreContract,
  documentStoreContract,
  projectListContract,
} from "@unitex/project-model/contract"
import { afterEach, describe, expect, test } from "vitest"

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
  const db = sqlite(file)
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
      db.exec("PRAGMA user_version=2")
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
  db.exec("PRAGMA journal_mode=WAL; PRAGMA user_version=2")
  // As after a crash: closing it would empty the log.
  for (const end of ["", "-wal"]) copyFileSync(newer + end, file + end)
  const log = readFileSync(file + "-wal")
  expect(log.length).toBeGreaterThan(0)
  await expect(desktopStorage(bridge(file)).projects.list()).rejects.toThrow(
    "newer"
  )
  expect(readFileSync(file + "-wal")).toEqual(log)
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

test("keeps multipart transfers apart and imports only into an empty project", async () => {
  const file = fresh()
  const id = crypto.randomUUID() as ProjectId
  const record = { id, name: "first", createdAt: 1, updatedAt: 2 }
  const bytes = new Uint8Array(chunkSize + 3)
  bytes[chunkSize] = 42
  const storage = desktopStorage(bridge(file), async (target) => {
    expect(await target.importProject(record, [bytes], [], [])).toBe(true)
    expect(
      await target.importProject({ ...record, name: "other" }, [], [], [])
    ).toBe(false)
    return true
  })
  const [document, hash, project] = await Promise.all([
    storage.documents.load(id),
    storage.blobs.put(bytes),
    storage.projects.get(id),
  ])
  expect(project).toEqual(record)
  expect(document.updates[0]![chunkSize]).toBe(42)
  expect((await storage.blobs.get(hash))![chunkSize]).toBe(42)
  expect(
    await desktopStorage(bridge(file), async () => {
      throw new Error("already migrated")
    }).projects.list()
  ).toEqual([record])
})

test("a failed import rolls back the project and every update, then retries", async () => {
  const file = fresh()
  const connection = bridge(file)
  const id = crypto.randomUUID() as ProjectId
  const record = { id, name: "paper", createdAt: 1, updatedAt: 2 }
  const updates = [Uint8Array.of(1), Uint8Array.of(2)]
  using db = new DatabaseSync(file)
  db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON updates
    WHEN NEW.data=x'02' BEGIN SELECT RAISE(ABORT,'interrupted'); END`)
  const open = () =>
    desktopStorage(connection, async (target) => {
      return target.importProject(record, updates, [], [])
    })
  const failed = open()
  await expect(failed.projects.list()).rejects.toThrow("failed")
  await expect(failed.documents.load(id)).rejects.toThrow("failed")
  expect(await desktopStorage(connection).projects.list()).toEqual([])
  expect((await desktopStorage(connection).documents.load(id)).updates).toEqual(
    []
  )
  db.exec("DROP TRIGGER reject_second")
  expect((await open().documents.load(id)).updates).toEqual(updates)
})

test("maps a full disk to the workspace's existing quota failure", async () => {
  const storage = desktopStorage({ storage: async () => ({ error: "full" }) })
  await expect(storage.projects.list()).rejects.toBeInstanceOf(DOMException)
  await expect(storage.projects.list()).rejects.toMatchObject({
    name: "QuotaExceededError",
  })
})

test("a pending takeover never restores a project deleted after a conflict", async () => {
  const file = fresh()
  const id = crypto.randomUUID() as ProjectId
  const record = { id, name: "paper", createdAt: 1, updatedAt: 1 }
  const updates = [Uint8Array.of(1)]
  const first = desktopStorage(bridge(file), async (target) => {
    await target.importProject(record, updates, [], [])
    return false
  })
  await first.projects.delete(id)
  await first.documents.delete(id)
  let retried = false
  const second = desktopStorage(bridge(file), async (target) => {
    retried = true
    expect(await target.importProject(record, updates, [], [])).toBe(false)
    return false
  })
  expect(await second.projects.list()).toEqual([])
  expect(retried).toBe(true)
})

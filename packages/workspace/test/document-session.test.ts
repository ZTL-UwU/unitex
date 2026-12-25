import {
  createProject,
  openStoredProject,
  type Project,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import { MemoryDocumentStore } from "@unitex/project-model/memory"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  keepDocument,
  openDocument,
  type DocumentSession,
} from "../src/document-session.ts"
import { openIndexedDbStorage } from "../src/indexeddb.ts"

const newStorage = () => openIndexedDbStorage(`session-${crypto.randomUUID()}`)

async function store(storage: ProjectStorage): Promise<ProjectId> {
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [{ path: "main.typ", text: "Hello" }],
  })
  if (!created.ok) throw new Error("Not created")
  const id = crypto.randomUUID() as ProjectId
  await storage.documents.append(id, Y.encodeStateAsUpdate(created.project.doc))
  await storage.projects.put({ id, name: "X", createdAt: 1, updatedAt: 1 })
  return id
}

async function open(storage: ProjectStorage, id: ProjectId) {
  const opened = await openDocument(storage, id)
  if (!opened.ok) throw new Error(opened.problem.type)
  return opened.session
}

const mainText = (project: Project) => {
  const { main } = project.view
  return main?.kind === "text" ? main.text : expect.fail("No main file")
}
const textOf = ({ project }: DocumentSession) => mainText(project).toString()
async function storedText(storage: ProjectStorage, id: ProjectId) {
  const { updates } = await storage.documents.load(id)
  const opened = openStoredProject(updates)
  return opened.ok ? mainText(opened.project).toString() : opened.problem.type
}

test("stores typing within a second, a few keys at a time", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const session = await open(storage, id)
  const append = vi.spyOn(storage.documents, "append")
  for (const key of " you all") mainText(session.project).insert(5, key)
  await vi.waitFor(
    async () => expect(await storedText(storage, id)).toBe("Hellolla uoy "),
    { timeout: 1000 }
  )
  expect(append.mock.calls.length).toBeLessThan(3)
  const record = await storage.projects.get(id)
  await vi.waitFor(async () =>
    expect((await storage.projects.get(id))!.updatedAt).toBeGreaterThan(1)
  )
  expect(record!.name).toBe("X")
  await session.close()
})

test("keeps windows the same, and stores in each what the other wrote", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const [a, b] = await Promise.all([open(storage, id), open(storage, id)])
  mainText(a.project).insert(5, " from a")
  mainText(b.project).insert(0, "b: ")
  await vi.waitFor(() => {
    expect(textOf(a)).toBe("b: Hello from a")
    expect(textOf(b)).toBe("b: Hello from a")
  })
  await a.close()
  await b.close()
  expect(await storedText(storage, id)).toBe("b: Hello from a")
})

test("brings a window up to date with edits not stored yet", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const a = await open(storage, id)
  // The disk of this window hangs, so the other cannot have it from there.
  vi.spyOn(storage.documents, "append").mockReturnValue(new Promise(() => {}))
  mainText(a.project).insert(5, " soon")
  const b = await open(storage, id)
  await vi.waitFor(() => expect(textOf(b)).toBe("Hello soon"))
})

test("does not lose edits that build on what another window never stored", async () => {
  const name = `session-${crypto.randomUUID()}`
  const storage = openIndexedDbStorage(name)
  const broken = openIndexedDbStorage(name)
  vi.spyOn(broken.documents, "append").mockRejectedValue(new Error("No"))
  const id = await store(storage)
  const a = await open(broken, id)
  const b = await open(storage, id)
  mainText(a.project).insert(5, " one")
  await vi.waitFor(() => expect(textOf(b)).toBe("Hello one"))
  mainText(b.project).insert(9, " two")
  await b.close()
  expect(await storedText(storage, id)).toBe("Hello one two")
})

test("says that saving fails, tries again, and loses nothing", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const session = await open(storage, id)
  const append = vi
    .spyOn(storage.documents, "append")
    .mockRejectedValueOnce(new DOMException("Full", "QuotaExceededError"))
    .mockRejectedValueOnce(
      Object.assign(new Error("limit"), { name: "StorageError" })
    )
    .mockRejectedValueOnce(new Error("Something else"))
  const heard = vi.fn()
  session.subscribe(heard)
  mainText(session.project).insert(5, " one")
  await vi.waitFor(() => expect(session.getSaveProblem()).toBe("full"))
  mainText(session.project).insert(9, " two")
  expect(await session.save()).toBe(false)
  expect(session.getSaveProblem()).toBe("too-large")
  expect(await session.save()).toBe(false)
  expect(session.getSaveProblem()).toBe("failed")
  // By itself, after some seconds.
  await vi.waitFor(() => expect(session.getSaveProblem()).toBe(null), {
    timeout: 5000,
  })
  expect(heard).toHaveBeenCalledTimes(4)
  expect(append).toHaveBeenCalledTimes(4)
  await session.close()
  expect(await storedText(storage, id)).toBe("Hello one two")
}, 10_000)

test("joins many small updates into one", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const session = await open(storage, id)
  for (let i = 0; i < 210; i++) {
    mainText(session.project).insert(0, "x")
    await session.save()
  }
  const { updates } = await storage.documents.load(id)
  expect(updates.length).toBeLessThan(30)
  await session.close()
  expect(await storedText(storage, id)).toBe(`${"x".repeat(210)}Hello`)
}, 20_000)

test("says why a project does not open", async () => {
  const storage = newStorage()
  const problemOf = async (id: ProjectId) => {
    const opened = await openDocument(storage, id)
    return opened.ok ? null : opened.problem.type
  }
  const id = crypto.randomUUID() as ProjectId
  expect(await problemOf(id)).toBe("not-found")
  await storage.projects.put({ id, name: "X", createdAt: 1, updatedAt: 1 })
  expect(await problemOf(id)).toBe("no-meta")
  await storage.documents.append(id, new Uint8Array([9, 9, 9, 9]))
  expect(await problemOf(id)).toBe("damaged")

  const newer = await store(storage)
  const doc = new Y.Doc()
  for (const update of (await storage.documents.load(newer)).updates) {
    Y.applyUpdate(doc, update)
  }
  doc.getMap("meta").set("schemaVersion", 99)
  await storage.documents.append(newer, Y.encodeStateAsUpdate(doc))
  expect(await problemOf(newer)).toBe("newer-schema")

  const documents = new MemoryDocumentStore()
  documents.load = async () => {
    throw new Error("No access")
  }
  const opened = await openDocument({ ...storage, documents }, newer)
  expect(opened).toMatchObject({ ok: false, problem: { type: "storage" } })
})

test("does not wait for a slow save when the window closes", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const session = await open(storage, id)
  const append = vi
    .spyOn(storage.documents, "append")
    .mockReturnValueOnce(new Promise(() => {}))
  mainText(session.project).insert(5, " one")
  void session.save()
  expect(append).toHaveBeenCalledTimes(1)
  mainText(session.project).insert(9, " two")
  dispatchEvent(new PageTransitionEvent("pagehide"))
  await vi.waitFor(async () =>
    expect(await storedText(storage, id)).toBe("Hello one two")
  )
})

test("a copy keeps no repairs of people who can only read, and tells no other account", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const server = {}
  const openCopy = async (scope: string, isReadOnly: boolean) => {
    const kept = await keepDocument(storage, id, {
      scope,
      server,
      isReadOnly: () => isReadOnly,
      onEdit: () => {},
      onServerEdit: () => {},
      onWaiting: () => {},
      onDeleted: () => {},
      isSafe: () => true,
    })
    return kept.ok ? kept.kept : expect.fail(kept.problem.type)
  }
  const [reader, writer, stranger] = await Promise.all([
    openCopy("ann", true),
    openCopy("ann", false),
    openCopy("ben", false),
  ])
  const add = (doc: Y.Doc, key: string) => doc.getMap("test").set(key, true)
  const keysOf = (doc: Y.Doc) => [...doc.getMap("test").keys()].sort()

  add(reader.doc, "repair")
  const others = new Y.Doc()
  add(others, "from-server")
  Y.applyUpdate(reader.doc, Y.encodeStateAsUpdate(others), server)
  add(writer.doc, "typed")
  await vi.waitFor(() => {
    expect(keysOf(writer.doc)).toEqual(["from-server", "typed"])
    expect(keysOf(reader.doc)).toEqual(["from-server", "repair", "typed"])
  })
  expect(keysOf(stranger.doc)).toEqual([])
  for (const kept of [reader, writer, stranger]) await kept.close()
  const stored = new Y.Doc()
  for (const update of (await storage.documents.load(id)).updates) {
    Y.applyUpdate(stored, update)
  }
  expect(keysOf(stored)).toEqual(["from-server", "typed"])
})

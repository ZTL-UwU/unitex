import {
  createProject,
  openProject,
  openStoredProject,
  type Project,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import { MemoryDocumentStore } from "@unitex/project-model/memory"
import { afterEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  keepDocument,
  openDocument,
  type DocumentSession,
  type KeepOptions,
} from "../src/document-session.ts"
import { openIndexedDbStorage, type BrowserStorage } from "../src/indexeddb.ts"
import {
  addUpdate,
  hasUpdate,
  nothingConfirmed,
} from "../src/server/confirmed.ts"
import { takePending, textIn } from "../src/server/left-over.ts"
import { editsElsewhere, fakeTime, passedOn } from "./fake-server.ts"

afterEach(() => void vi.useRealTimers())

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

test.for([
  ["keeps the history of a project that is only here", false],
  ["records nothing for an offline copy", true],
] as const)("%s", async ([, isCopy]) => {
  const storage = newStorage()
  const id = await store(storage)
  const { updates: before } = await storage.documents.load(id)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, before[0]!)
  const appended: Promise<void>[] = []
  doc.on("update", (update: Uint8Array) => {
    appended.push(storage.documents.append(id, update))
  })
  const opened = openProject(doc)
  if (!opened.ok) return expect.fail(opened.problem.type)
  for (let i = 0; i < 200; i++) mainText(opened.project).insert(5, "x")
  mainText(opened.project).delete(5, 199)
  await Promise.all(appended)

  // One more, and there are so many that they become one.
  const close = isCopy
    ? await openCopy(storage, id).then((kept) => {
        const again = openProject(kept.doc)
        if (again.ok) mainText(again.project).insert(5, "!")
        return () => kept.close()
      })
    : await open(storage, id).then((session) => {
        mainText(session.project).insert(5, "!")
        return () => session.close()
      })
  await close()
  const { updates, cursor } = await storage.documents.load(id)
  expect(updates).toHaveLength(1)
  expect(await storedText(storage, id)).toBe("Hello!x")
  const { parts, completeSince } = await storage.documents.loadHistory(id)
  // A copy has nothing but its content.
  expect(completeSince).toBe(isCopy ? cursor : 0)
  const whole = new Y.Doc({ gc: false })
  for (const { update } of parts) Y.applyUpdate(whole, update)
  let deleted = 0
  Y.iterateDeletedStructs(
    ...([
      new Y.Transaction(whole, null, true),
      Y.createDeleteSetFromStructStore(whole.store),
      (struct: Y.Item | Y.GC) => {
        const isText =
          struct instanceof Y.Item && struct.content instanceof Y.ContentString
        if (isText) deleted += struct.length
      },
    ] as const)
  )
  expect(deleted).toBe(isCopy ? 0 : 199)
})

/** Opens a window that reads the storage just before `a` ends, and asks after. */
async function openWhile(name: string, id: ProjectId, end: () => unknown) {
  const slow = openIndexedDbStorage(name)
  const load = slow.documents.load.bind(slow.documents)
  vi.spyOn(slow.documents, "load").mockImplementationOnce(async (it) => {
    const stored = await load(it)
    await end()
    return stored
  })
  return open(slow, id)
}

test("shows the last edits of a window that closes while this one opens", async () => {
  const name = `session-${crypto.randomUUID()}`
  const storage = openIndexedDbStorage(name)
  const id = await store(storage)
  const a = await open(storage, id)
  mainText(a.project).insert(5, " last")
  const b = await openWhile(name, id, () => a.close())
  await vi.waitFor(() => expect(textOf(b)).toBe("Hello last"))
  await b.close()
})

test("shows them if they could not be stored, too", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const name = `session-${crypto.randomUUID()}`
  const storage = openIndexedDbStorage(name)
  const id = await store(storage)
  const a = await open(storage, id)
  vi.spyOn(storage.documents, "append").mockRejectedValue(new Error("Full"))
  mainText(a.project).insert(5, " last")
  const b = await openWhile(name, id, () => a.close())
  await vi.waitFor(() => expect(textOf(b)).toBe("Hello last"))
  await b.close()
  expect(await storedText(storage, id)).toBe("Hello last")
})

test("shows the last edits of a tab that is closed while this one opens", async () => {
  const name = `session-${crypto.randomUUID()}`
  const storage = openIndexedDbStorage(name)
  const id = await store(storage)
  const a = await open(storage, id)
  // Stored already, so that only the storage has them.
  mainText(a.project).insert(5, " last")
  const post = BroadcastChannel.prototype.postMessage
  const b = await openWhile(name, id, async () => {
    await a.save()
    dispatchEvent(new PageTransitionEvent("pagehide"))
    // Nobody is there any more to answer.
    vi.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(
      function (this: BroadcastChannel, data: { type: string }) {
        if (data.type !== "hello") post.call(this, data)
      }
    )
  })
  await vi.waitFor(() => expect(textOf(b)).toBe("Hello last"))
  vi.restoreAllMocks()
  await a.close()
  await b.close()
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

/** A window of a copy of a project on a server. */
async function openCopy(
  storage: BrowserStorage,
  id: ProjectId,
  options: Partial<KeepOptions> = {}
) {
  const kept = await keepDocument(storage, id, {
    scope: "ann",
    beforeStoring: async () => true,
    server: {},
    isReadOnly: () => false,
    onEdit: () => {},
    onServerEdit: () => {},
    onWaiting: () => {},
    onDeleted: () => {},
    isSafe: () => true,
    ...options,
  })
  return kept.ok ? kept.kept : expect.fail(kept.problem.type)
}

test("a copy keeps no repairs of people who can only read, and tells no other account", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const server = {}
  const openCopy = async (scope: string, isReadOnly: boolean) => {
    const kept = await keepDocument(storage, id, {
      scope,
      beforeStoring: async () => true,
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

test("asks the other windows for what an edit builds on", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "",
    " one",
    " two"
  )
  const asked = vi.fn()
  channel.onmessage = ({ data }: MessageEvent<{ type: string }>) => {
    if (data.type === "hello") asked()
  }
  const session = await open(storage, id)
  await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce())
  // The first got lost on the way, and that window has not stored it either.
  asked.mockImplementation(() => channel.postMessage(passedOn(updates[0]!)))
  channel.postMessage(passedOn(updates[1]!))
  await vi.waitFor(() => expect(textOf(session)).toBe("Hello one two"), {
    timeout: 3000,
  })
  channel.close()
  await session.close()
  expect(await storedText(storage, id)).toBe("Hello one two")
})

test("looks in the storage for what an edit builds on", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "",
    " one",
    " two"
  )
  const session = await open(storage, id)
  await storage.documents.append(id, updates[0]!)
  channel.postMessage(passedOn(updates[1]!))
  await vi.waitFor(() => expect(textOf(session)).toBe("Hello one two"), {
    timeout: 3000,
  })
  channel.close()
  await session.close()
})

test("tells an edit that is late from one that nobody can add", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const storage = newStorage()
  const id = await store(storage)
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "ann",
    " one",
    " two",
    " three",
    " four"
  )
  const [one, two, , four] = updates.map((update) => passedOn(update))
  const [a, b] = [await openCopy(storage, id), await openCopy(storage, id)]
  const later = fakeTime()
  channel.postMessage(two)
  await later(28_000)
  expect(a.getWaiting()).not.toBeNull()
  expect(a.isStuck()).toBe(false)
  channel.postMessage(one)
  await later(500)
  expect(a.getWaiting()).toBeNull()

  // While the storage cannot be read, what is missing may be there.
  const load = vi.spyOn(storage.documents, "load")
  load.mockRejectedValue(new Error("No"))
  channel.postMessage(four)
  await later(90_000)
  expect(a.isStuck()).toBe(false)
  load.mockRestore()
  await later(380_000)
  expect(a.isStuck()).toBe(true)
  expect(b.isStuck()).toBe(true)

  // Only the person drops it, and then it is gone everywhere.
  expect(await a.dropStuck()).toBe(true)
  await later(500)
  expect(a.getWaiting()).toBeNull()
  await vi.waitFor(() => expect(b.getWaiting()).toBeNull())
  vi.useRealTimers()
  channel.close()
  await a.close()
  await b.close()
  const stored = new Y.Doc()
  for (const update of (await storage.documents.load(id)).updates) {
    Y.applyUpdate(stored, update)
  }
  expect(stored.store.pendingStructs).toBeNull()
  expect(await storedText(storage, id)).toBe("Hello one two")
}, 30_000)

test("looks for the next late edit at once, however long the last one took", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "ann",
    " one",
    " two",
    " three",
    " four"
  )
  const [one, two, , four] = updates.map((update) => passedOn(update))
  const kept = await openCopy(storage, id)
  const later = fakeTime()
  channel.postMessage(two)
  await later(20_000)
  channel.postMessage(one)
  // Messages take real time, on a busy computer more than `later` waits.
  await vi.waitFor(() => expect(kept.getWaiting()).toBeNull())

  await storage.documents.append(id, updates[2]!)
  channel.postMessage(four)
  await vi.waitFor(() => expect(kept.getWaiting()).not.toBeNull())
  await later(1000)
  expect(kept.getWaiting()).toBeNull()
  vi.useRealTimers()
  channel.close()
  await kept.close()
})

test("answers no messages that it does not know", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const kept = await openCopy(storage, id)
  const channel = new BroadcastChannel(`unitex-project-ann-${id}`)
  const heard: string[] = []
  channel.onmessage = ({ data }: MessageEvent<{ type: string }>) =>
    heard.push(data.type)
  const vector = Y.encodeStateVector(new Y.Doc())
  channel.postMessage({ type: "of a later version", vector })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(heard).not.toContain("update")
  channel.postMessage({ type: "hello", vector, isAnswer: true })
  await vi.waitFor(() => expect(heard).toContain("update"))
  channel.close()
  await kept.close()
})

/** Two windows with an edit that is stuck, each with its own storage. */
async function openWithStuck() {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const name = `session-${crypto.randomUUID()}`
  const [storage, other] = [
    openIndexedDbStorage(name),
    openIndexedDbStorage(name),
  ]
  const id = await store(storage)
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "ann",
    " one",
    " two"
  )
  const [a, b] = [await openCopy(storage, id), await openCopy(other, id)]
  const later = fakeTime()
  return {
    storage,
    other,
    id,
    a,
    b,
    later,
    /** What the stuck edit builds on. */
    base: updates[0]!,
    async getStuck() {
      channel.postMessage(passedOn(updates[1]!))
      channel.close()
      await later(40_000)
      expect(a.isStuck()).toBe(true)
      expect(b.getWaiting()).not.toBeNull()
    },
    async close() {
      vi.useRealTimers()
      await a.close()
      await b.close()
    },
    /** What the database has and cannot be added. */
    async storedWaiting() {
      const doc = new Y.Doc()
      for (const update of (await storage.documents.load(id)).updates) {
        Y.applyUpdate(doc, update)
      }
      return takePending(doc)
    },
  }
}

test.each(["refuses it at first", "is slow"])(
  "a discarded edit does not come back from a window whose storage %s",
  async (how) => {
    const { other, b, a, later, ...all } = await openWithStuck()
    const append = other.documents.append.bind(other.documents)
    let goOn = () => {}
    vi.spyOn(other.documents, "append").mockImplementation(async (...input) => {
      if (how !== "is slow") throw new Error("No")
      await new Promise<void>((resolve) => (goOn = resolve))
      await append(...input)
    })
    await all.getStuck()
    expect(await a.dropStuck()).toBe(true)
    await later(500)
    if (how === "is slow") goOn()
    else vi.mocked(other.documents.append).mockRestore()
    await later(5000)
    expect(b.getWaiting()).toBeNull()
    expect(await all.storedWaiting()).toBeNull()
    await all.close()
    expect(await all.storedWaiting()).toBeNull()
  },
  20_000
)

test("discards only the stuck edit if the database has another late one", async () => {
  const { storage, id, a, ...all } = await openWithStuck()
  await all.getStuck()
  const late = await editsElsewhere(storage, id, "ann", " x", " late")
  late.channel.close()
  await storage.documents.append(id, late.updates[1]!)
  expect(await a.dropStuck()).toBe(true)
  await all.later(500)
  await all.close()
  expect(textIn((await all.storedWaiting())!)).toBe(" late")
  await storage.documents.append(id, late.updates[0]!)
  expect(await storedText(storage, id)).toBe("Hello x late")
})

test("discards an edit also if the stored document changes meanwhile", async () => {
  const { storage, a, ...all } = await openWithStuck()
  await all.getStuck()
  // As when another window has just made one update of all.
  const compact = vi.spyOn(storage.documents, "compact")
  compact.mockResolvedValueOnce().mockResolvedValueOnce()
  expect(await a.dropStuck()).toBe(true)
  expect(compact).toHaveBeenCalledTimes(3)
  expect(await all.storedWaiting()).toBeNull()
  await all.close()
})

test("says if an edit could not be discarded, and keeps it everywhere", async () => {
  const { storage, a, b, ...all } = await openWithStuck()
  await all.getStuck()
  const compact = vi.spyOn(storage.documents, "compact")
  compact.mockRejectedValue(new Error("No"))
  expect(await a.dropStuck()).toBe(false)
  await all.later(500)
  expect(a.isStuck()).toBe(true)
  expect(b.getWaiting()).not.toBeNull()
  expect(await all.storedWaiting()).not.toBeNull()
  compact.mockRestore()
  expect(await a.dropStuck()).toBe(true)
  // The other window deletes it from the database first, in real time.
  await vi.waitFor(() => expect(b.getWaiting()).toBeNull())
  await all.close()
})

test("keeps a stuck edit whose base turns up in the database after all", async () => {
  const { storage, id, a, ...all } = await openWithStuck()
  await all.getStuck()
  // From the window that seemed to be gone.
  await storage.documents.append(id, all.base)
  expect(await a.dropStuck()).toBe(false)
  await all.close()
  expect(await storedText(storage, id)).toBe("Hello one two")
})

test("a repair of someone who only reads stays in their window as a whole", async () => {
  const storage = newStorage()
  const id = await store(storage)
  const server = {}
  const confirmed = nothingConfirmed()
  const reader = await openCopy(storage, id, {
    server,
    isReadOnly: () => true,
    onServerEdit: (update) => addUpdate(confirmed, update),
  })
  const other = await openCopy(storage, id, { isReadOnly: () => true })
  const textOfDoc = (doc: Y.Doc) => {
    const opened = openProject(doc)
    return opened.ok ? mainText(opened.project) : expect.fail("Damaged")
  }
  const text = textOfDoc(reader.doc)
  // As the editor does with line ends, in the middle of the change.
  text.observe((_, { origin }) => {
    if (origin !== server) return
    reader.doc.transact(() => {
      text.delete(5, 2)
      text.insert(5, "\n")
    })
  })
  const { updates, channel } = await editsElsewhere(
    storage,
    id,
    "ann",
    "\r\rEnd"
  )
  channel.close()
  Y.applyUpdate(reader.doc, updates[0]!, server)
  expect(text.toString()).toBe("Hello\nEnd")
  await vi.waitFor(() =>
    expect(textOfDoc(other.doc).toString()).toBe("Hello\r\rEnd")
  )
  await reader.save()
  expect(await storedText(storage, id)).toBe("Hello\r\rEnd")
  expect(hasUpdate(confirmed, updates[0]!)).toBe(true)
  expect(confirmed.edits.has(reader.doc.clientID)).toBe(false)
  await reader.close()
  await other.close()
})

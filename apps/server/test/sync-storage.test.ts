import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout } from "node:timers/promises"

import type { ContentHash, ProjectId } from "@unitex/project-model"
import { and, eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openDatabase } from "../src/database.ts"
import { document, documentUpdate } from "../src/schema.ts"
import { appendUpdates } from "../src/sync/documents.ts"
import { Room, type Outcome } from "../src/sync/room.ts"
import { createSync } from "../src/sync/sync.ts"
import {
  Browser,
  createPostgresDatabase,
  PASSWORD,
  startServer,
  type Person,
  type TestServer,
} from "./server.ts"
import { Proxy } from "./proxy.ts"
import {
  aWhile,
  changesOf,
  connect,
  eventually,
  newProject,
} from "./sync-client.ts"

const postgresUrl = process.env["UNITEX_TEST_DATABASE_URL"]

let server: TestServer
let url: string
let ann: Person
const clients: ReturnType<typeof connect>[] = []

beforeAll(async () => {
  server = await startServer()
  url = await server.listen()
  ann = await server.person("ann")
})
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function open(...args: Parameters<typeof connect>) {
  const client = connect(...args)
  clients.push(client)
  return client
}

/** What the database alone makes of a project. */
async function storedText(project: ProjectId, db = server.db): Promise<string> {
  const doc = new Y.Doc()
  const isProject = eq(document.projectId, project)
  const [row] = await db.select().from(document).where(isProject)
  if (row!.state) Y.applyUpdate(doc, row!.state)
  for (const { update } of await updatesOf(project, db))
    Y.applyUpdate(doc, update)
  expect(doc.store.pendingStructs).toBeNull()
  const [file] = doc.getMap<Y.Map<Y.Text>>("files").values()
  return file!.get("text")!.toString()
}

const updatesOf = (project: ProjectId, db = server.db) =>
  db
    .select()
    .from(documentUpdate)
    .where(
      and(
        eq(documentUpdate.projectId, project),
        eq(documentUpdate.kind, "source")
      )
    )
    .orderBy(documentUpdate.seq)

test("merging the stored updates loses no edit that arrives meanwhile", async () => {
  const id = await newProject(ann)
  const ben = await server.person("ben")
  await server.addMember(id, ben, "editor")
  const a = open(url, ann, id)
  const b = open(url, ben, id)
  await a.saved()
  await b.saved()
  // Each waits for the last, or they would be stored as one.
  const type = async (client: typeof a, letter: string) => {
    const main = client.main()
    for (let i = 0; i < 1100; i++) {
      main.insert(0, letter)
      await vi.waitFor(() => expect(client.provider.unsyncedChanges).toBe(0), {
        interval: 1,
      })
    }
  }
  await Promise.all([type(a, "a"), type(b, "b")])

  await eventually(() => expect(a.text()).toBe(b.text()))
  expect(a.text()).toHaveLength(2205)
  expect([...a.closed, ...b.closed]).toEqual([])
  const updates = await updatesOf(id)
  expect(updates.length).toBeLessThan(2000)
  expect(updates.at(-1)!.seq).toBeGreaterThan(2000)
  expect(await storedText(id)).toBe(a.text())
}, 30_000)

test("an edit that cannot be stored is not acknowledged, and comes again", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const id = await newProject(ann)
  const a = open(url, ann, id)
  const b = open(url, ann, id)
  await a.saved()
  await b.saved()
  const broken = vi
    .spyOn(server.db, "transaction")
    .mockRejectedValue(new Error("The disk is full"))
  a.main().insert(0, "x")
  await eventually(() => expect(a.closed).toContain("try-again"))
  expect(a.provider.unsyncedChanges).toBeGreaterThan(0)
  // Nobody has seen what may never be stored.
  expect(b.text()).toBe("Hello")
  expect(await storedText(id)).toBe("Hello")
  expect(log).toHaveBeenCalled()

  broken.mockRestore()
  await a.saved()
  expect(await storedText(id)).toBe("xHello")
  await eventually(() => expect(b.text()).toBe("xHello"))
})

test("nobody sees an edit that may never be stored", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const id = await newProject(ann)
  const a = open(url, ann, id)
  await a.saved()
  let fail!: () => void
  const storing = vi.spyOn(server.db, "transaction").mockReturnValue(
    new Promise((_, reject) => {
      fail = () => reject(new Error("The disk is full"))
    })
  )
  a.main().insert(0, "x")
  await eventually(() => expect(storing).toHaveBeenCalled())

  const b = open(url, ann, id)
  const files = vi.fn()
  const reading = server.sync.filesOf(id).then(files, () => {})
  await aWhile()
  expect(b.provider.synced).toBe(false)
  expect(files).not.toHaveBeenCalled()
  a.destroy()
  fail()
  await reading
  expect(files).not.toHaveBeenCalled()
  storing.mockRestore()
  await b.saved()
  expect(b.text()).toBe("Hello")
})

test("what was typed offline only counts as saved once all of it is", async () => {
  const id = await newProject(ann)
  const a = open(url, ann, id)
  await a.saved()
  a.disconnect()
  for (const text of ["A", "B", "C"]) {
    a.main().insert(0, text)
    // One message each.
    await setTimeout(5)
  }
  const { transaction } = server.db
  vi.spyOn(server.db, "transaction").mockImplementation(async (...args) => {
    await setTimeout(50)
    return transaction.apply(server.db, args)
  })
  let stored: Promise<string> | undefined
  a.provider.on("unsyncedChanges", ({ number }: { number: number }) => {
    if (number === 0) stored ??= storedText(id)
  })
  await setTimeout(50)
  await a.connect()
  await eventually(() => expect(stored).toBeDefined())
  expect(await stored).toBe("CBAHello")
  // It goes on counting right.
  a.main().insert(0, "D")
  expect(a.provider.unsyncedChanges).toBe(1)
  await a.saved()
  expect(await storedText(id)).toBe("DCBAHello")
})

/**
 * Edits that are fast in the order they come, and slow in any other. Two people
 * insert many pieces at one place, and the first piece of one refers to the
 * last of the other, so that Yjs cannot begin with the easier one.
 */
function slowEdits(count: number): Uint8Array[] {
  const edits: Uint8Array[] = []
  for (const clientID of [1, 2]) {
    const doc = new Y.Doc()
    doc.clientID = clientID
    if (clientID === 2) {
      doc.getArray("links").insert(0, [0])
      const [first] = doc.store.clients.get(2) as [Y.Item]
      first.origin = Y.createID(1, count - 1)
      edits.push(Y.encodeStateAsUpdate(doc))
    }
    doc.on("update", (update: Uint8Array) => edits.push(update))
    for (let done = 0; done < count; done += 50) {
      doc.transact(() => {
        for (let i = 0; i < 50; i++) doc.getArray("pieces").insert(0, [0])
      })
    }
  }
  return edits
}

test("a project that takes edits can be opened again soon", async () => {
  const id = await newProject(ann)
  const key = { project: id, kind: "source" } as const
  const member = {
    account: { id: ann.id, name: "ann" },
    mayWrite: true,
    send() {},
    close: vi.fn(),
  }
  const enter = async () => {
    const onEnd = vi.fn()
    const room = new Room({ db: server.db, key, onEnd })
    room.enter(member)
    await room.ready()
    const leave = () => {
      room.leave(member)
      return eventually(() => expect(onEnd).toHaveBeenCalled())
    }
    return { room, leave }
  }
  const first = await enter()
  const outcomes = new Set<Outcome>()
  // Together they would take about 10 seconds, in small steps.
  for (const edit of slowEdits(12_000)) {
    if (!first.room.isReady) await first.room.ready()
    outcomes.add(first.room.apply(edit, member))
    await first.room.stored()
  }
  expect(outcomes).toEqual(new Set(["applied", "too-large"]))
  await first.leave()

  const second = await enter()
  // It was at most this slow when the edits came.
  expect(second.room.loadingMs).toBeLessThan(3 * first.room.loadingMs)
  expect(member.close).not.toHaveBeenCalled()
  await second.leave()
  // The same for a browser, which gets everything at once.
  const a = open(url, ann, id)
  await vi.waitFor(() => expect(a.provider.synced).toBe(true), 30_000)
  expect(a.text()).toBe("Hello")
}, 90_000)

/** Another sync server on the same database, as if in another process. */
async function startSecond() {
  const sync = createSync(server)
  const http = createServer()
  sync.attach(http)
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const { port } = http.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${port}`,
    async stop() {
      http.close()
      await sync.close()
    },
  }
}

test("a second server on one database loses no edit of either", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const id = await newProject(ann)
  const second = await startSecond()
  const a = open(url, ann, id)
  const b = open(second.url, ann, id)
  await a.saved()
  await b.saved()

  a.main().insert(0, "a")
  await a.saved()
  b.main().insert(0, "b")
  await eventually(() => expect(b.text()).toMatch(/^(ab|ba)Hello$/))
  await b.saved()
  // It had to read the document again before it could write.
  expect(b.closed).toEqual(["try-again"])
  expect(log.mock.calls.flat().join()).toContain("Something else")
  expect(await storedText(id)).toBe(b.text())

  // Also if it has to read it again for another reason.
  a.main().insert(0, "c")
  await a.saved()
  const damaged = new Y.Doc()
  Y.applyUpdate(damaged, Y.encodeStateAsUpdate(b.doc))
  damaged.getMap("meta").set("schemaVersion", 2)
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const c = open(second.url, ann, id, damaged)
  await eventually(() => expect(c.closed).toContain("refused"))
  await eventually(() => expect(b.text()).toBe(a.text()))
  b.destroy()
  await second.stop()
})

test("a server that stops stores everything and says to come back", async () => {
  const id = await newProject(ann)
  const second = await startSecond()
  const a = open(second.url, ann, id)
  await a.saved()
  a.provider.on("close", () => a.disconnect())
  const { transaction } = server.db
  const storing = vi
    .spyOn(server.db, "transaction")
    .mockImplementation(async (...args) => {
      await setTimeout(300)
      return transaction.apply(server.db, args)
    })
  a.main().insert(0, "x")
  await eventually(() => expect(storing).toHaveBeenCalled())
  await second.stop()
  await eventually(() => expect(a.closed).toEqual(["try-again"]))
  expect(a.provider.unsyncedChanges).toBe(0)
  expect(await storedText(id)).toBe("xHello")
})

test("what a store that was given up still writes is neither lost nor twice", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const id = await newProject(ann)
  const a = open(url, ann, id)
  await a.saved()
  const { transaction } = server.db
  type Transaction = Parameters<typeof transaction>
  const run = (args: Transaction) => transaction.apply(server.db, args)
  let givenUp: Transaction
  vi.spyOn(server.db, "transaction")
    .mockImplementationOnce(async (...store) => {
      givenUp = store
      throw new Error("The database does not answer")
    })
    // The next room reads the document, and only then it is written.
    .mockImplementationOnce(async (...load) => {
      const document = await run(load)
      await run(givenUp)
      return document
    })
  a.main().insert(0, "x")
  await eventually(() => expect(a.closed).toHaveLength(2))
  await a.saved()
  expect(a.text()).toBe("xHello")
  expect(await storedText(id)).toBe("xHello")
  // The first content and this edit.
  expect(await updatesOf(id)).toHaveLength(2)
})

test("until a merged state is stored, nothing counts on it", async () => {
  const id = await newProject(ann)
  const key = { project: id, kind: "source" } as const
  const [first] = await updatesOf(id)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, first!.update)
  const edits: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => edits.push(update))
  // So large that it has to be merged at once.
  doc.getMap("files").set("large", "x".repeat(60_000))
  for (let i = 0; i < 20; i++)
    doc.getText("notes").insert(0, "x".repeat(60_000))
  await appendUpdates(server.db, key, 1, edits, false)

  const { transaction } = server.db
  let compact!: () => void
  const compacting = vi
    .spyOn(server.db, "transaction")
    .mockImplementationOnce((...load) => transaction.apply(server.db, load))
    .mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (compact = resolve))
      return transaction.apply(server.db, args)
    })
  const member = {
    account: { id: ann.id, name: "ann" },
    mayWrite: true,
    send() {},
    close: vi.fn(),
  }
  const room = new Room({ db: server.db, key, onEnd: () => {} })
  room.enter(member)
  await eventually(() => expect(compacting).toHaveBeenCalledTimes(2))
  const { loadingMs } = room
  expect(room.updates).toHaveLength(22)
  const more = changesOf(doc, () => doc.getText("notes").insert(0, "y"))
  expect(room.apply(more, member)).toBe("applied")
  expect(room.loadingMs).toBeGreaterThan(loadingMs)
  compact()
  await room.stored()
  // The merged state, and the edit once more.
  expect(room.updates).toHaveLength(2)
  expect(await updatesOf(id)).toHaveLength(1)
  room.leave(member)
  expect(member.close).not.toHaveBeenCalled()
})

test("a document that nobody has open leaves the memory", async () => {
  const id = await newProject(ann)
  const a = open(url, ann, id)
  await a.saved()
  for (let i = 0; i < 60; i++) {
    a.main().insert(0, "x")
    await a.saved()
  }
  expect((await updatesOf(id)).length).toBeGreaterThan(50)
  a.destroy()
  // It merges what is left first.
  await eventually(async () => expect(await updatesOf(id)).toHaveLength(0))

  // If it was still there, it would not know about this.
  const [row] = await server.db
    .select()
    .from(document)
    .where(eq(document.projectId, id))
  const before = Y.encodeStateVector(a.doc)
  a.main().insert(0, "new ")
  const update = Y.encodeStateAsUpdate(a.doc, before)
  const key = { project: id, kind: "source" } as const
  await appendUpdates(server.db, key, row!.seq, [update], false)
  const again = open(url, ann, id)
  await again.saved()
  expect(again.text()).toMatch(/^new xxx/)
})

test("files of a project that cannot be read do not count as unused", async () => {
  const { id } = await ann.client.createProject({ body: { name: "New" } })
  expect(await server.sync.filesOf(id)).toEqual(new Set())
  const doc = new Y.Doc()
  doc.getMap("meta").set("schemaVersion", 99)
  const update = Y.encodeStateAsUpdate(doc)
  await appendUpdates(
    server.db,
    { project: id, kind: "source" },
    0,
    [update],
    false
  )
  await expect(server.sync.filesOf(id)).rejects.toThrow("newer-schema")
})

test("files of entries that are broken now are still in use", async () => {
  const hash = "a".repeat(64) as ContentHash
  const id = await newProject(ann, "", [
    { path: "a.png", blob: { hash, size: 1 } },
  ])
  const a = open(url, ann, id)
  await a.saved()
  for (const file of a.doc.getMap<Y.Map<unknown>>("files").values()) {
    file.set("path", "../a.png")
  }
  await a.saved()
  expect(a.project().view.files).toHaveLength(0)
  expect(await server.sync.filesOf(id)).toEqual(new Set([hash]))
})

test("nobody stays if the database does not say who they are", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const a = open(url, ann, await newProject(ann))
  await a.saved()
  vi.spyOn(server.db, "select").mockReturnValue({
    from: () => ({ where: () => new Promise(() => {}) }),
  } as never)
  await vi.waitFor(() => expect(a.closed).toContain("try-again"), 12_000)
}, 20_000)

test.runIf(postgresUrl)(
  "a connection to the database that breaks silently holds up nobody for long",
  async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { url: databaseUrl, drop } = await createPostgresDatabase(
      postgresUrl!
    )
    const address = new URL(databaseUrl)
    const proxy = await Proxy.start(address.hostname, Number(address.port))
    address.host = `127.0.0.1:${proxy.port}`
    const giveUpMs = 1500
    const other = await startServer(
      {},
      undefined,
      openDatabase(address.href, giveUpMs)
    )
    try {
      const person = await other.person("ann")
      const id = await newProject(person)
      const a = open(await other.listen(), person, id)
      await a.saved()

      // Postgres waits for the end of the transaction, with its locks.
      const { transaction } = other.db
      vi.spyOn(other.db, "transaction").mockImplementationOnce((work, config) =>
        transaction(async (tx) => {
          const result = await work(tx)
          proxy.silence()
          return result
        }, config)
      )
      a.main().insert(0, "x")
      const start = performance.now()
      await vi.waitFor(() => expect(a.closed).toContain("try-again"), 10_000)
      a.main().insert(0, "y")
      await a.saved()
      expect(performance.now() - start).toBeLessThan(4 * giveUpMs)
      expect(await storedText(id, other.db)).toBe("yxHello")
      // Those that broke are not used again.
      const again = performance.now()
      await Promise.all(
        Array.from({ length: 30 }, () => updatesOf(id, other.db))
      )
      expect(performance.now() - again).toBeLessThan(giveUpMs / 2)
    } finally {
      for (const client of clients.splice(0)) client.destroy()
      await other.close()
      proxy.close()
      await drop()
    }
  },
  30_000
)

// PGlite lives in one process, so this needs a real server.
test.runIf(postgresUrl)(
  "killing the server in the middle of edits loses nothing acknowledged",
  async () => {
    const { url: databaseUrl, drop } = await createPostgresDatabase(
      postgresUrl!
    )
    // The same one each time, so that the clients find the server again.
    const probe = createServer().listen(0, "127.0.0.1")
    await once(probe, "listening")
    const { port } = probe.address() as AddressInfo
    probe.close()
    const origin = `http://127.0.0.1:${port}`

    const folder = await mkdtemp(join(tmpdir(), "unitex-data-"))
    let running: ChildProcess | undefined
    const start = async () => {
      running = spawn(
        process.execPath,
        [join(import.meta.dirname, "../src/main.ts")],
        {
          env: {
            UNITEX_URL: origin,
            UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
            UNITEX_PORT: String(port),
            UNITEX_DATA_FOLDER: folder,
            DATABASE_URL: databaseUrl,
          },
          stdio: ["ignore", "pipe", "inherit"],
        }
      )
      const lines = createInterface(running.stdout!)[Symbol.asyncIterator]()
      await lines.next()
      return lines
    }

    const { db, close } = await openDatabase(databaseUrl)
    try {
      const code = await (await start()).next()
      const [setupCode] = /\S+$/.exec(code.value as string)!
      const person = new Browser(
        { request: (input, init) => fetch(input as string, init) },
        origin
      )
      await person.client.signUp({
        body: {
          name: "Ann",
          email: "a@example.org",
          password: PASSWORD,
          setupCode,
        },
      })
      const id = await newProject(person, "")
      const ws = origin.replace("http", "ws")
      const typing = [open(ws, person, id), open(ws, person, id)].map(
        (client, i) => ({ client, name: "ab"[i]!, count: 0 })
      )
      for (const { client } of typing) await client.saved()

      for (let round = 0; round < 3; round++) {
        const timer = setInterval(() => {
          for (const one of typing) {
            const { client, name } = one
            client.main().insert(client.main().length, `${name}${one.count++};`)
          }
        }, 1)
        await setTimeout(300 + 200 * Math.random())
        running!.kill("SIGKILL")
        await once(running!, "exit")
        // The provider counts what it waits for, and answers come in order.
        const acknowledged = typing.map(
          ({ client, count }) => count - client.provider.unsyncedChanges
        )
        clearInterval(timer)

        const stored = await storedText(id, db)
        typing.forEach(({ name }, i) => {
          expect(acknowledged[i]).toBeGreaterThan(round * 20)
          const missing = Array.from(
            { length: acknowledged[i]! },
            (_, n) => `${name}${n};`
          ).filter((edit) => !stored.includes(edit))
          expect(missing).toEqual([])
        })

        await start()
        for (const { client } of typing) await client.saved()
        await eventually(() =>
          expect(typing[0]!.client.text()).toBe(typing[1]!.client.text())
        )
        // Nothing twice either.
        const text = typing[0]!.client.text()
        const edits = text.split(";").slice(0, -1)
        expect(edits).toHaveLength(typing[0]!.count + typing[1]!.count)
        expect(new Set(edits).size).toBe(edits.length)
        expect(await storedText(id, db)).toBe(text)
      }
    } finally {
      for (const client of clients.splice(0)) client.destroy()
      running?.kill("SIGKILL")
      await close()
      await drop()
      await rm(folder, { recursive: true })
    }
  },
  60_000
)

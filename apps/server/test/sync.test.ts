import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"

import { hashContent, type ProjectId } from "@unitex/project-model"
import {
  closeReasonOf,
  MAX_DOCUMENT_BYTES,
  SOURCE_DOCUMENT,
  syncPath,
  type CloseReason,
  PROJECT_CHANGED,
} from "@unitex/server-api"
import { eq } from "drizzle-orm"
import {
  createEncoder,
  toUint8Array,
  writeUint8,
  writeVarString,
  writeVarUint,
  writeVarUint8Array,
  type Encoder,
} from "lib0/encoding"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { WebSocket } from "ws"
import * as Y from "yjs"

import { resetPassword } from "../src/reset-password.ts"
import { project, session } from "../src/schema.ts"
import {
  messages,
  presenceMessage,
  savedMessage,
  syncMessage,
  syncMessages,
} from "../src/sync/protocol.ts"
import { MAX_ITEMS } from "../src/sync/yjs.ts"
import {
  PASSWORD,
  startServer,
  type Browser,
  type Person,
  type TestServer,
} from "./server.ts"
import {
  aWhile,
  changesOf,
  connect as connectTo,
  eventually,
  firstContent,
  newProject,
  socketsOf,
} from "./sync-client.ts"

let server: TestServer
let url: string
let ann: Person
let ben: Person
let eve: Person
const clients: ReturnType<typeof connectTo>[] = []

beforeAll(async () => {
  server = await startServer()
  url = await server.listen()
  ann = await server.person("ann")
  ben = await server.person("ben")
  eve = await server.person("eve")
})
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

/** Closed after the test. */
function connect(
  person: Pick<Browser, "cookies" | "origin">,
  id: ProjectId,
  offline?: Y.Doc
) {
  const client = connectTo(url, person, id, offline)
  clients.push(client)
  return client
}

/** Ann's, with these people in it. */
async function shared(members: [Person, "editor" | "viewer"][], text?: string) {
  const id = await newProject(ann, text)
  for (const [person, role] of members) {
    await server.addMember(id, person, role)
  }
  return id
}

/** Without a provider, to send anything at all. */
async function openSocket(
  person: Pick<Browser, "cookies" | "origin">,
  id: ProjectId
) {
  const socket = new (socketsOf(person))(url + syncPath(id))
  const closed = once(socket, "close").then(([code]) =>
    closeReasonOf(code as number)
  )
  await once(socket, "open")
  return { socket, closed }
}

/** An update with these pieces, which Yjs would not write. */
function handmade(write: (encoder: Encoder) => void, clients = 1): Uint8Array {
  const encoder = createEncoder()
  writeVarUint(encoder, clients)
  write(encoder)
  // No deletions.
  writeVarUint(encoder, 0)
  return toUint8Array(encoder)
}

/** One item with many values, which takes 2 bytes for each. */
function oneItem(count: number, clientID = 1): Uint8Array {
  const doc = new Y.Doc()
  doc.clientID = clientID
  doc.getArray("values").insert(0, Array(count).fill({}))
  return Y.encodeStateAsUpdate(doc)
}

/** An edit that is small as bytes, and large in memory. */
function pieces(count: number, clientID = 1): Uint8Array {
  const doc = new Y.Doc()
  doc.clientID = clientID
  const list = doc.getArray("pieces")
  // Backwards, or Yjs would make one piece of them.
  doc.transact(() => {
    for (let i = 0; i < count; i++) list.insert(0, [0])
  })
  return Y.encodeStateAsUpdate(doc)
}

describe("editing together", () => {
  test("two people see each other's edits, also those made offline", async () => {
    const id = await shared([[ben, "editor"]])
    const a = connect(ann, id)
    const b = connect(ben, id)
    await a.saved()
    await b.saved()
    a.main().insert(5, " world")
    b.main().insert(0, "> ")
    await eventually(() => {
      expect(a.text()).toBe("> Hello world")
      expect(b.text()).toBe("> Hello world")
    })

    a.disconnect()
    a.main().insert(0, "A")
    b.main().delete(0, 2)
    await b.saved()
    await a.connect()
    // Typed on, before the server has what was typed offline.
    a.main().insert(1, "B")
    await a.saved()
    await eventually(() => {
      expect(a.text()).toBe("ABHello world")
      expect(b.text()).toBe("ABHello world")
    })
  })

  test("of two clients that fill a new project at once, one does", async () => {
    const { id } = await ann.client.createProject({ body: { name: "New" } })
    await server.addMember(id, ben, "editor")
    const early = connect(ben, id)
    await early.saved()
    expect(() => early.project()).toThrow("no-meta")

    const fill = ({ client }: Person, text: string) =>
      client
        .fillProject({ params: { project: id }, body: firstContent(text) })
        .then(
          () => text,
          (error: { code: string }) => error.code
        )
    const results = await Promise.all([fill(ann, "Ann's"), fill(ben, "Ben's")])
    expect(results).toContain("already-filled")
    const winner = results.find((result) => result !== "already-filled")
    // Whoever had it open already gets the content too, and only once.
    await eventually(() => expect(early.text()).toBe(winner))
    expect(early.project().view.files).toHaveLength(1)

    const read = vi.fn()
    await expect(server.sync.fill(id, ann.id, read)).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()

    const half = firstContent().slice(0, -20)
    const other = await ann.client.createProject({ body: { name: "Other" } })
    await expect(
      ann.client.fillProject({ params: { project: other.id }, body: half })
    ).rejects.toMatchObject({ code: "invalid-request" })
  })

  test("the list of projects says when the content changed", async () => {
    const id = await shared([])
    const old = new Date(Date.now() - 1000 * 60 * 60)
    const updatedAt = async () =>
      (await ann.client.getProject({ params: { project: id } })).updatedAt
    await server.db
      .update(project)
      .set({ updatedAt: old })
      .where(eq(project.id, id))
    const a = connect(ann, id)
    await a.saved()
    expect(await updatedAt()).toBe(old.getTime())
    a.main().insert(0, "x")
    await a.saved()
    const changed = await updatedAt()
    expect(changed).toBeGreaterThan(Date.now() - 10_000)
    // Not again for every letter.
    a.main().insert(0, "y")
    await a.saved()
    expect(await updatedAt()).toBe(changed)
  })

  test("a build waits for the client's edits, also for a deletion", async () => {
    const content = new TextEncoder().encode("a figure")
    const hash = await hashContent(content)
    const foreign = await hashContent(new TextEncoder().encode("secret"))
    const other = await newProject(ann, "")
    await server.filesOf(other).put(new TextEncoder().encode("secret"))
    const id = await newProject(ann, "Hello world", [
      { path: "a.png", blob: { hash, size: content.length } },
      { path: "b.png", blob: { hash: foreign, size: 6 } },
    ])
    await ann.client.uploadFile({
      params: { project: id, hash },
      body: content,
    })
    const a = connect(ann, id)
    await a.saved()

    a.disconnect()
    a.main().delete(5, 6)
    const wanted = Y.encodeSnapshot(Y.snapshot(a.doc))
    // One deletion of nothing.
    const odd = new Uint8Array([1, 1, 1, 0, 0, 0])
    await expect(server.sync.snapshotWith(id, odd, 100)).rejects.toThrow(
      "Not a snapshot"
    )
    expect(await server.sync.snapshotWith(id, wanted, 100)).toBeNull()

    const waiting = server.sync.snapshotWith(id, wanted, 10_000)
    await aWhile()
    await a.connect()
    const result = await waiting
    expect(result).toMatchObject({
      ok: true,
      snapshot: {
        requirement: { main: "main.tex" },
        files: [
          { path: "a.png", content: { bytes: content } },
          { path: "main.tex", content: { text: "Hello" } },
        ],
      },
      // Another project's file, which this one only names.
      problems: [{ path: "b.png", problem: "missing" }],
    })
    expect(await server.sync.filesOf(id)).toEqual(new Set([hash, foreign]))
  })
})

describe("permissions", () => {
  test("someone without access cannot tell whether a project exists", async () => {
    const id = await shared([])
    const reasons = async (person: Pick<Browser, "cookies" | "origin">) => {
      const all: CloseReason[] = []
      for (const project of [id, randomUUID(), "x"] as ProjectId[]) {
        all.push(await (await openSocket(person, project)).closed)
      }
      return all
    }
    expect(await reasons(eve)).toEqual(Array(3).fill("no-access"))
    expect(await reasons(server.browser())).toEqual(Array(3).fill("signed-out"))

    // A browser adds the cookie also for a page of another site.
    const socket = new (socketsOf(ann))(url + syncPath(id), {
      headers: {
        origin: "https://evil.example",
        cookie: [...ann.cookies].map((pair) => pair.join("=")).join("; "),
      },
    })
    const [error] = (await once(socket, "error")) as [Error]
    expect(error.message).toContain("403")
  })

  test("a viewer reads, and edits of theirs are ignored", async () => {
    const id = await shared([[ben, "viewer"]], "ab")
    const a = connect(ann, id)
    await a.saved()
    a.main().insert(1, "\r")
    await a.saved()
    const b = connect(ben, id)
    await b.saved()
    expect(b.provider.authorizedScope).toBe("readonly")

    // As the editor repairs a carriage return when it opens a file.
    b.main().delete(1, 1)
    b.main().insert(1, "\n")
    a.main().insert(3, "!")
    await eventually(() => expect(b.text()).toBe("a\nb!"))
    await a.saved()
    expect(a.text()).toBe("a\rb!")
    expect(b.closed).toEqual([])

    // Coming back with them is no different.
    b.disconnect()
    await eventually(() => expect(b.provider.synced).toBe(false))
    await b.connect()
    await eventually(() => expect(b.provider.synced).toBe(true))
    a.main().insert(4, "!")
    await eventually(() => expect(b.text()).toBe("a\nb!!"))
    expect(a.text()).toBe("a\rb!!")
    expect(b.closed).toEqual([])
  })

  test("a changed role applies to open connections", async () => {
    const id = await shared([[ben, "viewer"]])
    const params = { project: id, user: ben.id }
    const a = connect(ann, id)
    const b = connect(ben, id)
    await a.saved()
    await b.saved()
    b.main().insert(0, "1")
    await aWhile()
    expect(b.provider.unsyncedChanges).toBe(1)
    expect(a.text()).toBe("Hello")

    await ann.client.changeRole({ params, body: { role: "editor" } })
    // Also gets what was ignored before.
    await eventually(() => expect(a.text()).toBe("1Hello"))
    await b.saved()
    expect(b.provider.authorizedScope).toBe("read-write")

    await ann.client.changeRole({ params, body: { role: "viewer" } })
    await eventually(() => expect(b.provider.authorizedScope).toBe("readonly"))
    b.main().insert(0, "2")
    await aWhile()
    expect(a.text()).toBe("1Hello")
    expect(b.closed).toEqual([])
  })

  /** What ends someone's access while they have the project open. */
  const endings: Record<
    string,
    [CloseReason, (person: Person, id: ProjectId) => Promise<unknown>]
  > = {
    "being removed": [
      "no-access",
      ({ id: user }, id) =>
        ann.client.removeMember({ params: { project: id, user } }),
    ],
    leaving: [
      "no-access",
      ({ client }, id) => client.leaveProject({ params: { project: id } }),
    ],
    "a deleted project": [
      "project-deleted",
      (_, id) => ann.client.deleteProject({ params: { project: id } }),
    ],
    "signing out": ["signed-out", ({ client }) => client.signOut()],
    "a changed password": [
      "signed-out",
      ({ client }) =>
        client.changePassword({ body: { current: PASSWORD, next: PASSWORD } }),
    ],
    // From the command line, and so in another process.
    "a reset password": [
      "signed-out",
      ({ email }) => resetPassword(server.auth, email),
    ],
    "an expired session": [
      "signed-out",
      ({ id }) =>
        server.db
          .update(session)
          .set({ expiresAt: new Date() })
          .where(eq(session.userId, id)),
    ],
  }
  test("losing access ends the connection within seconds", async () => {
    // At once, because each waits for the next check.
    const projects = new Map<string, ProjectId>()
    for (const name in endings) projects.set(name, await shared([]))
    await Promise.all(
      Object.entries(endings).map(async ([name, [reason, end]]) => {
        const person = await server.person("member")
        const id = projects.get(name)!
        await server.addMember(id, person, "editor")
        const a = connect(ann, id)
        const b = connect(person, id)
        await a.saved()
        await b.saved()
        await end(person, id)
        await vi.waitFor(() => expect(b.closed, name).toEqual([reason]), 4000)
        // Nobody else is affected.
        const all = reason === "project-deleted" ? [reason] : []
        expect(a.closed, name).toEqual(all)
      })
    )
  })

  describe("while nobody does anything", { timeout: 15_000 }, () => {
    let quiet: TestServer
    let address: string
    let owner: Person
    beforeAll(async () => {
      quiet = await startServer({}, undefined, undefined, 200)
      address = await quiet.listen()
      owner = await quiet.person("owner")
    })
    afterAll(() => quiet.close())

    /** As from another process, so the server hears nothing of it. */
    const signOut = ({ id }: Person) =>
      quiet.db.delete(session).where(eq(session.userId, id))
    /** Until the server has stopped asking. */
    const untilQuiet = () => sleep(2700)
    const open = (person: Person, id: ProjectId) => {
      const client = connectTo(address, person, id)
      clients.push(client)
      return client
    }
    async function openBoth() {
      const id = await newProject(owner)
      const member = await quiet.person("member")
      await quiet.addMember(id, member, "editor")
      const a = open(owner, id)
      const b = open(member, id)
      await a.saved()
      await b.saved()
      await untilQuiet()
      return { id, member, a, b }
    }

    test("the database is left alone, and asked before the next edit", async () => {
      const { member, a, b } = await openBoth()
      const queries = vi.spyOn(quiet.db, "select")
      const share = () => b.provider.awareness!.setLocalState({ note: 1 })
      share()
      await vi.waitFor(() => expect(queries).toHaveBeenCalled())
      await untilQuiet()
      queries.mockClear()
      // Clients repeat it every 15 seconds.
      for (let i = 0; i < 3; i++) {
        share()
        await sleep(800)
      }
      expect(queries).not.toHaveBeenCalled()

      await signOut(member)
      const before = b.text()
      a.main().insert(0, "Not for everyone")
      await a.saved()
      await vi.waitFor(() => expect(b.closed).toEqual(["signed-out"]))
      expect(b.text()).toBe(before)
      expect(a.closed).toEqual([])
    })

    test("an edit of someone who lost their access is not taken", async () => {
      const { member, a, b } = await openBoth()
      await signOut(member)
      b.main().insert(0, "Too late")
      await vi.waitFor(() => expect(b.closed).toEqual(["signed-out"]))
      a.main().insert(0, "1")
      await a.saved()
      await aWhile()
      expect(a.text()).not.toContain("Too late")
    })

    test("being removed still ends the connection", async () => {
      const { id, member, a, b } = await openBoth()
      const params = { project: id, user: member.id }
      await owner.client.removeMember({ params })
      await vi.waitFor(() => expect(b.closed).toEqual(["no-access"]))
      expect(a.closed).toEqual([])
    })

    test("edits wait for a database that wakes up slowly", async () => {
      const { member, a, b } = await openBoth()
      await signOut(member)
      vi.spyOn(console, "error").mockImplementation(() => {})
      const select = vi.spyOn(quiet.db, "select").mockImplementation(() => {
        throw new Error("Not awake yet")
      })
      a.main().insert(0, "Later")
      b.main().insert(0, "Never")
      await sleep(1000)
      expect(select).toHaveBeenCalled()
      expect(b.text()).not.toContain("Later")
      expect(a.text()).not.toContain("Never")
      expect(a.provider.unsyncedChanges).toBeGreaterThan(0)
      select.mockRestore()
      await a.saved()
      await vi.waitFor(() => expect(b.closed).toEqual(["signed-out"]))
      expect(b.text()).not.toContain("Later")
      expect(a.text()).not.toContain("Never")
      expect(a.closed).toEqual([])
    })

    test("someone who lost their access gets no first text and none later", async () => {
      const { id } = await owner.client.createProject({
        body: { name: "Empty" },
      })
      const member = await quiet.person("member")
      await quiet.addMember(id, member, "editor")
      const socket = new (socketsOf(member))(address + syncPath(id))
      const got: Buffer[] = []
      socket.on("message", (data: Buffer) => got.push(data))
      const closed = once(socket, "close")
      await once(socket, "open")
      await untilQuiet()
      await signOut(member)
      const [code] = await Promise.all([
        closed.then(([code]) => closeReasonOf(code as number)),
        owner.client.fillProject({
          params: { project: id },
          body: firstContent("Secret"),
        }),
      ])
      expect(code).toBe("signed-out")
      expect(Buffer.concat(got).includes("Secret")).toBe(false)
    })

    test("someone the others stopped seeing cannot come back unasked", async () => {
      const { id, member, a } = await openBoth()
      const names = () =>
        [...a.provider.awareness!.getStates().values()].map(
          (state) => state["note"]
        )
      const socket = new (socketsOf(member))(address + syncPath(id))
      const closed = once(socket, "close")
      await once(socket, "open")
      const share = (client: number, state: string) => {
        const encoder = createEncoder()
        for (const number of [1, client, 1]) writeVarUint(encoder, number)
        writeVarString(encoder, state)
        const message = createEncoder()
        writeVarString(message, SOURCE_DOCUMENT)
        writeVarUint(message, messages.awareness)
        writeVarUint8Array(message, toUint8Array(encoder))
        socket.send(toUint8Array(message))
      }
      // It is no state, so nobody sees this client.
      share(1, "0")
      await untilQuiet()
      await signOut(member)
      share(2, '{"note":"Boo"}')
      const [code] = await closed
      expect(closeReasonOf(code as number)).toBe("signed-out")
      expect(names()).not.toContain("Boo")
    })

    test("a request that waits for the database ends with the server", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const stopped = await startServer({}, undefined, undefined, 200)
      const at = await stopped.listen()
      const person = await stopped.person("person")
      const { id } = await person.client.createProject({
        body: { name: "Empty" },
      })
      const socket = new (socketsOf(person))(at + syncPath(id))
      await once(socket, "open")
      await untilQuiet()
      const { select } = stopped.db
      vi.spyOn(stopped.db, "select").mockImplementation(((
        fields: Record<string, unknown>
      ) => {
        if (fields?.["id"] === session.id) throw new Error("Not awake yet")
        return select.call(stopped.db, fields as never)
      }) as never)
      const filling = person.client
        .fillProject({ params: { project: id }, body: firstContent("Text") })
        .then(
          () => "filled",
          (error: { code?: string }) => error.code
        )
      await sleep(300)
      await stopped.sync.close()
      expect(await filling).toBe("storage-unavailable")
      await stopped.close()
    })

    test("asking for the text counts as doing something", async () => {
      const id = await newProject(owner, "Secret")
      const member = await quiet.person("member")
      await quiet.addMember(id, member, "viewer")
      const socket = new (socketsOf(member))(address + syncPath(id))
      const got: Buffer[] = []
      socket.on("message", (data: Buffer) => got.push(data))
      const closed = once(socket, "close")
      await once(socket, "open")
      await untilQuiet()
      await signOut(member)
      socket.send(
        syncMessage(SOURCE_DOCUMENT, "stateVector", new Uint8Array([0]))
      )
      const [code] = await closed
      expect(closeReasonOf(code as number)).toBe("signed-out")
      expect(Buffer.concat(got).includes("Secret")).toBe(false)
    })
  })

  test("an edit that arrives after the project is gone says so", async () => {
    const id = await shared([])
    const a = connect(ann, id)
    await a.saved()
    await server.db.delete(project).where(eq(project.id, id))
    a.main().insert(0, "x")
    await vi.waitFor(() => expect(a.closed).toEqual(["project-deleted"]), 1000)
  })
})

describe("what a collaborator may send", () => {
  /** The first message, which has the server ask for what is missing. */
  const hello = syncMessage(
    SOURCE_DOCUMENT,
    "stateVector",
    Y.encodeStateVector(new Y.Doc())
  )
  const raise = (doc: Y.Doc) => doc.getMap("meta").set("schemaVersion", 2)

  test("nothing of it harms the others or the stored project", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const id = await shared([[eve, "editor"]])
    const a = connect(ann, id)
    await a.saved()
    const evil = new Y.Doc()
    Y.applyUpdate(evil, Y.encodeStateAsUpdate(a.doc))
    const edit = changesOf(evil, () => evil.getMap("files").set("x", "junk"))
    const deletion = new Y.Doc()
    Y.applyUpdate(deletion, Y.encodeStateAsUpdate(a.doc))

    const nested = new Y.Doc()
    const large = new Y.Doc()
    const lists = new Y.Doc()
    const deep = new Y.Doc()

    const filledBy = a.doc.store.clients.keys().next().value!
    const contentOf = (isWanted: (client: number) => boolean) => {
      for (;;) {
        const content = firstContent("Again")
        const [first] = Y.decodeUpdate(content).structs
        if (isWanted(first!.id.client)) return content
      }
    }

    const hostile: Record<string, [string | Uint8Array, CloseReason?]> = {
      text: ["hello"],
      "no message": [new Uint8Array()],
      noise: [crypto.getRandomValues(new Uint8Array(1000))],
      "another document": [syncMessage("comments", "update", edit)],
      "half an edit": [
        syncMessage(SOURCE_DOCUMENT, "update", edit.slice(0, -3)),
      ],
      // The first part is sound, and Yjs applies it before it sees the rest.
      "an edit with a broken end": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          new Uint8Array([...edit.slice(0, -1), 1, 1, 200])
        ),
      ],
      "a higher schema version": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          changesOf(evil, () => raise(evil))
        ),
      ],
      "no schema version": [
        syncMessage(
          SOURCE_DOCUMENT,
          "missing",
          changesOf(deletion, () =>
            deletion.getMap("meta").delete("schemaVersion")
          )
        ),
      ],
      // Yjs lets the one with the higher client ID win.
      "a second first content": [
        syncMessage(
          SOURCE_DOCUMENT,
          "missing",
          contentOf((id) => id < filledBy)
        ),
      ],
      "a second one that wins": [
        syncMessage(
          SOURCE_DOCUMENT,
          "missing",
          contentOf((id) => id > filledBy)
        ),
      ],
      "a deletion of nothing": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          new Uint8Array([0, 1, 1, 1, 0, 0])
        ),
      ],
      // One piece can hold millions of values. Only old versions made these.
      "a piece with JSON": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          handmade((encoder) => {
            writeVarUint(encoder, 1)
            writeVarUint(encoder, 1)
            writeVarUint(encoder, 0)
            writeUint8(encoder, 2)
            writeVarUint(encoder, 1)
            writeVarString(encoder, "x")
            writeVarUint(encoder, 1)
            writeVarString(encoder, "[]")
          })
        ),
      ],
      "very many people without edits": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          handmade((encoder) => {
            for (let i = 0; i <= MAX_ITEMS; i++) {
              writeVarUint(encoder, 0)
              writeVarUint(encoder, i)
              writeVarUint(encoder, 0)
            }
          }, MAX_ITEMS + 1)
        ),
      ],
      "very many people without deletions": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          handmade((encoder) => {
            writeVarUint(encoder, MAX_ITEMS + 1)
            for (let i = 0; i <= MAX_ITEMS; i++) {
              writeVarUint(encoder, i)
              writeVarUint(encoder, 0)
            }
          }, 0)
        ),
      ],
      "very many values in one piece": [
        syncMessage(SOURCE_DOCUMENT, "update", oneItem(MAX_ITEMS + 1)),
      ],
      "very many values in a few": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          changesOf(lists, () =>
            lists
              .getArray("values")
              .insert(0, Array(20).fill(Array(MAX_ITEMS / 20).fill(0)))
          )
        ),
      ],
      "a very deep value": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          changesOf(deep, () => {
            let value: unknown[] = []
            for (let i = 0; i < 1000; i++) value = [value]
            deep.getArray("values").insert(0, [value])
          })
        ),
      ],
      "one very large value": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          changesOf(large, () =>
            large.getMap("files").set("x", Array(100_000).fill({}))
          )
        ),
      ],
      // Each goes through the whole document.
      "overlapping deletions": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          new Uint8Array([0, 1, 1, 2, 0, 9, 0, 9])
        ),
      ],
      "a document inside the document": [
        syncMessage(
          SOURCE_DOCUMENT,
          "update",
          changesOf(nested, () => nested.getMap("files").set("x", new Y.Doc()))
        ),
      ],
      "very many small pieces": [
        syncMessage(SOURCE_DOCUMENT, "update", pieces(MAX_ITEMS + 1)),
      ],
      "an endless message": [
        new Uint8Array(MAX_DOCUMENT_BYTES + 2000),
        "too-large",
      ],
    }
    for (const [name, [message, reason = "refused"]] of Object.entries(
      hostile
    )) {
      const { socket, closed } = await openSocket(eve, id)
      socket.on("error", () => {})
      socket.send(hello)
      socket.send(message)
      expect(await closed, name).toBe(reason)
      a.main().insert(0, ".")
      await a.saved()
    }

    const dots = ".".repeat(Object.keys(hostile).length)
    expect(a.closed).toEqual([])
    expect(a.text()).toBe(`${dots}Hello`)
    a.destroy()
    // Read again from the database.
    const again = connect(ann, id)
    await again.saved()
    expect(again.text()).toBe(`${dots}Hello`)
    expect(again.project().view.files).toHaveLength(1)
  })

  test("an edit without the ones before it is not saved", async () => {
    const id = await shared([])
    const a = connect(ann, id)
    await a.saved()
    const later = new Y.Doc()
    Y.applyUpdate(later, Y.encodeStateAsUpdate(a.doc))
    const files = later.getMap("files")
    const before = changesOf(later, () => files.set("x", "1"))
    const after = changesOf(later, () => files.set("x", "2"))
    const { socket } = await openSocket(ann, id)
    let saved = 0
    socket.on("message", (data: Buffer) => {
      if (data.equals(savedMessage(SOURCE_DOCUMENT))) saved++
    })
    socket.send(hello)
    socket.send(syncMessage(SOURCE_DOCUMENT, "update", after))
    await aWhile()
    expect(saved).toBe(0)
    // Forgotten, so it has to come again.
    socket.send(syncMessage(SOURCE_DOCUMENT, "update", before))
    await eventually(() => expect(saved).toBe(1))
    expect(a.doc.getMap("files").get("x")).toBe("1")
    socket.terminate()
  })

  test("a document has a largest size, and deleting makes room", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const id = await shared([[ben, "editor"]])
    const a = connect(ann, id)
    const b = connect(ben, id)
    await a.saved()
    await b.saved()
    const most = MAX_DOCUMENT_BYTES * 0.6
    a.main().insert(0, "a".repeat(most))
    await a.saved()
    // Fits into a message, but not into the document.
    b.main().insert(0, "b".repeat(most))
    await eventually(() => expect(b.closed).toEqual(["too-large"]))

    a.main().delete(0, most)
    await a.saved()
    await b.connect()
    await b.saved()
    await eventually(() => expect(a.main().length).toBe(most + 5))
  }, 30_000)

  test.each([
    ["pieces", pieces, MAX_ITEMS * 0.3],
    ["values", oneItem, MAX_ITEMS * 0.6],
  ] as const)(
    "many small %s cannot fill the memory over time either",
    async (name, make, count) => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      // Whoever costs the server this much has to wait, also in other tests.
      const busy = await server.person("busy")
      const other = await server.person("other")
      const id = await shared([
        [busy, "editor"],
        [other, "editor"],
      ])
      // Each piece has a value. In the other order it would take too long, see
      // the next test.
      const [first, second] = [2, 1].map((clientID) =>
        syncMessage(SOURCE_DOCUMENT, "update", make(count, clientID))
      )
      const one = await openSocket(busy, id)
      one.socket.send(first!)
      one.socket.send(second!)
      expect(await one.closed).toBe("too-large")
      // Nor once it was read from the database again. Now nobody has it open.
      await aWhile()
      const two = await openSocket(other, id)
      two.socket.send(second!)
      expect(await two.closed).toBe("too-large")
      const a = connect(ann, id)
      await a.saved()
      expect(a.doc.getArray(name)).toHaveLength(count)
      expect(a.text()).toBe("Hello")
    },
    30_000
  )

  test("deleted values that Yjs keeps for undoing are fine", async () => {
    const id = await shared([])
    const a = connect(ann, id)
    await a.saved()
    a.disconnect()
    const meta = a.doc.getMap("meta")
    const undo = new Y.UndoManager(meta)
    for (let i = 0; i < 1000; i++) meta.set("main", `${i}.tex`)
    // Yjs made one item of them.
    const largest = Math.max(
      ...[...a.doc.store.clients.values()].flat().map(({ length }) => length)
    )
    expect(largest).toBe(999)
    await a.connect()
    await a.saved()
    undo.undo()
    await a.saved()
    expect(a.closed).toEqual([])
  })

  test("an edit cannot stop the server for long", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const mallory = await server.person("mallory")
    const id = await shared([[mallory, "editor"]])
    const a = connect(ann, id)
    await a.saved()
    const { socket, closed } = await openSocket(mallory, id)
    for (const clientID of [1, 2]) {
      const edit = pieces(20_000, clientID)
      socket.send(syncMessage(SOURCE_DOCUMENT, "update", edit))
    }
    a.main().insert(0, "x")
    const start = performance.now()
    await a.saved()
    // Without a limit, this takes about 30 seconds.
    expect(performance.now() - start).toBeLessThan(6000)
    expect(await closed).toBe("too-large")
    expect(a.text()).toBe("xHello")
    expect(a.closed).toEqual([])
    // And not again and again.
    expect(await (await openSocket(mallory, id)).closed).toBe("too-many")
  }, 60_000)

  test("a flood is slowed down, and does not slow down others", async () => {
    const flood = await server.person("flood")
    const id = await shared([[flood, "editor"]])
    const a = connect(ann, id)
    await a.saved()
    let answers = 0
    // More connections do not help.
    const sockets = await Promise.all(
      Array.from({ length: 4 }, () => openSocket(flood, id))
    )
    for (const { socket } of sockets) {
      socket.on("message", (data: Buffer) => {
        // Each message below gets one like it, and other things.
        if (data[hello.length - 3] === syncMessages.stateVector) answers++
      })
      for (let i = 0; i < 1000; i++) socket.send(hello)
    }
    const start = performance.now()
    const seconds = () => (performance.now() - start) / 1000
    while (seconds() < 2) {
      a.main().insert(0, "x")
      const typedAt = seconds()
      await a.saved()
      expect(seconds() - typedAt).toBeLessThan(0.5)
      await sleep(10)
    }
    // What an account has at once, and then 200 for each second.
    expect(answers).toBeGreaterThan(900)
    expect(answers).toBeLessThan(1100 + 200 * seconds())
    for (const { socket } of sockets) socket.terminate()
  })

  test("someone who does not read is disconnected", async () => {
    const id = await shared([[eve, "viewer"]])
    const a = connect(ann, id)
    await a.saved()
    a.main().insert(0, "x".repeat(4 * 1024 * 1024))
    await a.saved()
    const { socket, closed } = await openSocket(eve, id)
    const cutOff = vi.spyOn(WebSocket.prototype, "terminate")
    socket.pause()
    // Each asks for the document. Together more than may wait for a reader.
    for (let i = 0; i < 12; i++) socket.send(hello)
    await eventually(() => expect(cutOff).toHaveBeenCalled())
    socket.resume()
    // Without a code, as this was not agreed on.
    expect(await closed).toBe("try-again")
    expect(a.closed).toEqual([])
  }, 30_000)

  test("one account cannot have any number of connections", async () => {
    const id = await shared([])
    const open = await Promise.all(
      Array.from({ length: 21 }, () => openSocket(ann, id))
    )
    expect(await Promise.race(open.map(({ closed }) => closed))).toBe(
      "too-many"
    )
    await aWhile()
    const left = open.filter(({ socket }) => socket.readyState === socket.OPEN)
    expect(left).toHaveLength(20)
    for (const { socket } of open) socket.terminate()
  })

  test("nobody can appear as, or remove, someone else", async () => {
    const id = await shared([
      [ben, "editor"],
      [eve, "viewer"],
    ])
    const a = connect(ann, id)
    const b = connect(ben, id)
    const e = connect(eve, id)
    const people = { ann, ben, eve }
    const seenBy = (viewer: typeof a, name: "ann" | "eve") =>
      [...viewer.provider.awareness!.getStates()].filter(
        ([client, state]) =>
          client !== viewer.doc.clientID && state.user?.id === people[name].id
      )
    const stateOf = (name: "ann" | "eve") => seenBy(b, name)[0]?.[1]
    const user = (name: "ann" | "eve", isReader = false) => ({
      id: people[name].id,
      name,
      color: expect.any(Number),
      isReader,
    })
    await Promise.all([a, b, e].map((client) => client.saved()))

    const annIsHere = { user: user("ann"), file: null, selection: null }
    e.provider.setAwarenessField("user", { id: ann.id, name: "ann", html: "" })
    await eventually(() => {
      expect(stateOf("ann")).toEqual(annIsHere)
      expect(stateOf("eve")).toEqual({ ...annIsHere, user: user("eve", true) })
      expect(seenBy(e, "ann")).toHaveLength(1)
    })

    // Eve says that Ann moved, and then that she left, by all that she may
    // know her by.
    const known = seenBy(e, "ann")[0]![0]
    expect(known).not.toBe(a.doc.clientID)
    const notAnn = JSON.stringify({ user: { id: eve.id, name: "Not Ann" } })
    const sockets: WebSocket[] = []
    const pretend = async (client: number) => {
      const { socket } = await openSocket(eve, id)
      sockets.push(socket)
      for (const state of [notAnn, "null", notAnn]) {
        socket.send(
          presenceMessage(SOURCE_DOCUMENT, [{ client, clock: 1000, state }])
        )
      }
    }
    await pretend(known)
    await pretend(a.doc.clientID)
    await aWhile()
    expect(seenBy(b, "ann")).toEqual([[known, annIsHere]])

    // Not either while Ann is away, and she never meets Eve as herself.
    a.disconnect()
    await eventually(() => expect(stateOf("ann")).toBeUndefined())
    await pretend(a.doc.clientID)
    await aWhile()
    a.provider.setAwarenessField("file", "main")
    await a.connect()
    await eventually(() => {
      expect(stateOf("ann")).toEqual({ ...annIsHere, file: "main" })
      // The last two sockets named the same client, so they count as one.
      expect(seenBy(a, "eve")).toHaveLength(3)
    })
    expect(a.provider.awareness!.getLocalState()).toEqual({ file: "main" })
    expect(seenBy(a, "ann")).toEqual([])
    for (const socket of sockets) socket.terminate()
    await eventually(() => expect(seenBy(b, "eve")).toHaveLength(1))

    // Whoever really leaves is gone.
    a.disconnect()
    await eventually(() => expect(stateOf("ann")).toBeUndefined())
    expect(stateOf("eve")).toBeDefined()
    // And there again when they come back.
    await a.connect()
    await vi.waitFor(() => expect(stateOf("ann")).toBeDefined(), 2000)
    expect(e.closed).toEqual([])

    // Someone who was away sees at once who is there and does nothing.
    b.disconnect()
    await eventually(() => expect(stateOf("eve")).toBeUndefined())
    await b.connect()
    await vi.waitFor(() => expect(stateOf("eve")).toBeDefined(), 2000)
  })

  test("people have a colour each, in all their windows", async () => {
    const id = await shared([
      [ben, "editor"],
      [eve, "viewer"],
    ])
    const a = connect(ann, id)
    const windows = [connect(ben, id), connect(ben, id), connect(eve, id)]
    const usersSeenBy = (of: typeof a) =>
      [...of.provider.awareness!.getStates()].flatMap(([client, { user }]) =>
        client === of.doc.clientID
          ? []
          : [user as { id: string; color: number; isReader: boolean }]
      )
    await eventually(() => expect(usersSeenBy(a)).toHaveLength(3))
    const colours = new Map(usersSeenBy(a).map(({ id, color }) => [id, color]))
    expect(colours.size).toBe(2)
    expect(new Set(colours.values()).size).toBe(2)
    for (const { id, color } of usersSeenBy(a)) {
      expect(color).toBe(colours.get(id))
    }
    // Ben sees the same colour for Eve, and not his other window.
    await eventually(() => {
      const seen = usersSeenBy(windows[0]!)
      expect(seen.map(({ id }) => id).sort()).toEqual([ann.id, eve.id].sort())
      expect(seen.find(({ id }) => id === eve.id)?.color).toBe(
        colours.get(eve.id)
      )
    })

    await ann.client.changeRole({
      params: { project: id, user: eve.id },
      body: { role: "editor" },
    })
    await eventually(() =>
      expect(usersSeenBy(a).filter(({ isReader }) => isReader)).toEqual([])
    )
  })

  test("whoever answers pings stays, also when others come", async () => {
    // Not the others: when the clock goes back, their accounts seem to owe
    // the server a lot of time.
    const quiet = await server.person("quiet")
    const watching = await server.person("watching")
    const late = await server.person("late")
    const id = await newProject(quiet)
    await server.addMember(id, watching, "viewer")
    await server.addMember(id, late, "viewer")
    const { socket } = await openSocket(quiet, id)
    const state = JSON.stringify({ file: "main" })
    socket.send(
      presenceMessage(SOURCE_DOCUMENT, [{ client: 1, clock: 1, state }])
    )
    const w = connect(watching, id)
    const awareness = w.provider.awareness!
    const news = vi.fn()
    await eventually(() => expect(awareness.getStates().size).toBe(2))
    // What is on its way to everyone arrives after the greeting.
    await aWhile()
    awareness.on("update", ({ updated }: { updated: number[] }) => {
      if (updated.some((client) => client !== w.doc.clientID)) news()
    })

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16_000 })
    try {
      const l = connect(late, id)
      await eventually(() =>
        expect(l.provider.awareness!.getStates().size).toBe(3)
      )
      expect(news).not.toHaveBeenCalled()
      socket.send(new Uint8Array([messages.pong]))
      await eventually(() => expect(news).toHaveBeenCalledOnce())
      // Not for each.
      socket.send(new Uint8Array([messages.pong]))
      await aWhile()
      expect(news).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      socket.terminate()
    }
  })

  test("a list of many people is not read", async () => {
    const id = await shared([[eve, "viewer"]])
    const a = connect(ann, id)
    await a.saved()
    const { socket } = await openSocket(eve, id)
    const parse = vi.spyOn(JSON, "parse")
    const many = Array.from({ length: 3000 }, () => ({
      client: 1,
      clock: 1,
      state: "7",
    }))
    socket.send(presenceMessage(SOURCE_DOCUMENT, many))
    await aWhile()
    expect(parse).not.toHaveBeenCalledWith("7")
    // Clients send lists after they were asleep, so it stays.
    expect(socket.readyState).toBe(socket.OPEN)
    socket.terminate()
  })

  test("everyone who is there hears of a new name or role, once", async () => {
    const id = await shared([[ben, "editor"]])
    const b = connect(ben, id)
    await b.saved()
    const heard: string[] = []
    b.provider.on("stateless", ({ payload }: { payload: string }) =>
      heard.push(payload)
    )
    const rename = (name: string) =>
      ann.client.renameProject({ params: { project: id }, body: { name } })
    await rename("Thes")
    await rename("Thesis")
    await vi.waitFor(() => expect(heard).toEqual([PROJECT_CHANGED]), 3000)
    // It has this name already.
    await rename("Thesis")
    await sleep(1200)
    expect(heard).toHaveLength(1)

    // An owner may write as before, but also share.
    await ann.client.changeRole({
      params: { project: id, user: ben.id },
      body: { role: "owner" },
    })
    await vi.waitFor(() => expect(heard).toHaveLength(2), 4000)
  }, 10_000)
})

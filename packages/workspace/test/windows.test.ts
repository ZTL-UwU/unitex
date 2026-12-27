import { hashContent, openProject, type ProjectId } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openCopies, type OfflineCopies } from "../src/server/copies.ts"
import {
  openServerDocument,
  type ServerDocument,
} from "../src/server/server-document.ts"
import {
  addCopy,
  fakeClient,
  homeWith,
  listed,
  mainText,
  newAccount,
  newId,
  picture,
  stateOf,
} from "./fake-server.ts"
import { hasAll, ServerSocket, SyncServer } from "./sync-server.ts"

/** Set `UNITEX_SYNC_ROUNDS` to try more often than is needed every time. */
const ROUNDS = Number(import.meta.env["UNITEX_SYNC_ROUNDS"] || 8)
const AT_ONCE = 8
const TYPING_MS = 2000

beforeEach(() => void vi.stubGlobal("WebSocket", ServerSocket))
afterEach(() => void vi.unstubAllGlobals())

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const chance = (share: number) => Math.random() < share
const upTo = (max: number) => Math.floor(Math.random() * max)

/** One account with a project that is open here and there, on a real client. */
async function newProject() {
  const host = `${crypto.randomUUID()}.example`
  const server = new SyncServer()
  SyncServer.all.set(host, server)
  const account = newAccount()
  const id = newId()
  const { client, files } = fakeClient()
  files.add(await hashContent(picture))
  client.getProject = async () =>
    listed(id, server.mayWrite ? "editor" : "viewer")
  // Each window has a connection to the database of its own.
  const copiesHere = () => openCopies(host, account)
  const copies = copiesHere()
  await copies.follow([listed(id)])
  await addCopy(copies, id)
  const { updates } = await copies.storage.documents.load(id)
  for (const update of updates) Y.applyUpdate(server.doc, update)

  return {
    id,
    server,
    copies,
    async open(): Promise<ServerDocument> {
      const home = {
        ...homeWith(copiesHere(), client),
        origin: `https://${host}`,
      }
      const opened = await openServerDocument(home, id)
      if (!opened.ok) throw new Error(opened.problem.type)
      return opened.session
    },
  }
}

/** What the database says and has, or null if it counts as unsent. */
async function storedAsSent(copies: OfflineCopies, id: ProjectId) {
  const { updates } = await copies.storage.documents.load(id)
  if ((await stateOf(copies, id))!.hasUnsent) return null
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc
}

function textIn(doc: Y.Doc): Y.Text {
  const opened = openProject(doc)
  if (!opened.ok) throw new Error(opened.problem.type)
  return mainText(opened.project)
}

const isUpToDate = (server: SyncServer, { sync, project }: ServerDocument) =>
  sync.getState().connection === "connected" &&
  !sync.getState().hasUnsent &&
  hasAll(project.doc, server.doc) &&
  hasAll(server.doc, project.doc)

test("what builds on an edit that is not here does not count as sent", async () => {
  const { id, server, copies, open } = await newProject()
  const first = await open()
  const second = await open()
  await vi.waitFor(() => {
    expect(isUpToDate(server, first)).toBe(true)
    expect(isUpToDate(server, second)).toBe(true)
  })

  // Another window has an edit that this one never heard of, and builds on it.
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(server.doc))
  const updates: Uint8Array[] = []
  other.on("update", (update: Uint8Array) => updates.push(update))
  const text = textIn(other)
  text.insert(5, "R")
  text.insert(6, " UNSENT")
  await second.close()
  const channel = new BroadcastChannel(`unitex-project-${copies.name}-${id}`)
  channel.postMessage({
    type: "update",
    update: updates[1],
    isFromServer: false,
  })
  await vi.waitFor(() => expect(first.sync.getState().hasUnsent).toBe(true))
  // It is in the database as well, where it does not count as sent either.
  await vi.waitFor(async () => {
    const stored = await storedAsSent(copies, id)
    expect(stored).toBeNull()
  })

  server.add(updates[0]!)
  await vi.waitFor(() =>
    expect(mainText(first.project).toString()).toBe("HelloR UNSENT")
  )
  await vi.waitFor(() => expect(isUpToDate(server, first)).toBe(true))
  channel.close()
  await first.close()
})

async function round() {
  const { id, server, copies, open } = await newProject()
  const windows = [await open(), await open()]
  const wrong: string[] = []
  const typed: string[] = []
  let checks = 0
  const check = (session: ServerDocument) => {
    const { hasUnsent, isReadOnly, isDeleted } = session.sync.getState()
    // What the editor repairs for someone who only reads stays with them.
    if (hasUnsent || isReadOnly || isDeleted) return
    checks++
    if (!hasAll(server.doc, session.project.doc)) wrong.push("window")
  }
  const checkStored = async () => {
    const doc = await storedAsSent(copies, id)
    if (!doc) return
    checks++
    if (!hasAll(server.doc, doc)) wrong.push("database")
  }
  const watch = (session: ServerDocument) =>
    session.sync.subscribe(() => check(session))
  windows.forEach(watch)

  function edit({ project, sync }: ServerDocument) {
    const text = mainText(project)
    const content = text.toString()
    const at = content.indexOf("x", upTo(content.length + 1))
    if (at >= 0 && chance(0.3)) return text.delete(at, 1)
    // Each is there once, and nobody deletes them.
    const isOwn = !sync.getState().isReadOnly && chance(0.7)
    const key = isOwn ? String.fromCharCode(0x4e00 + typed.length) : "x"
    if (isOwn) typed.push(key)
    text.insert(upTo(content.length + 1), key)
  }

  const until = Date.now() + TYPING_MS
  while (Date.now() < until) {
    const at = upTo(windows.length)
    const session = windows[at]!
    if (chance(0.03)) server.setRole(chance(0.6))
    if (chance(0.03)) server.cut()
    if (chance(0.15)) session.sync.retry()
    if (chance(0.03)) void checkStored()
    if (chance(0.5)) edit(session)
    if (chance(0.03)) {
      // Often in the middle of something.
      edit(session)
      windows.splice(at, 1)
      const closing = session.close()
      if (chance(0.5)) await closing
    }
    if (windows.length === 0 || (windows.length < 3 && chance(0.03))) {
      const opened = await open()
      watch(opened)
      windows.push(opened)
    }
    await sleep(upTo(chance(0.1) ? 120 : 15))
  }
  server.setRole(true)
  // Sometimes nobody is left, and the list of projects sends what there is.
  if (chance(0.5)) {
    for (const session of windows.splice(0)) await session.close()
    windows.push(await open())
  }
  const isQuiet = () => windows.every((session) => isUpToDate(server, session))
  for (let i = 0; i < 200 && !isQuiet(); i++) {
    if (i % 20 === 0) for (const { sync } of windows) sync.retry()
    await sleep(25)
  }
  const isLate = !isQuiet()
  for (const session of windows) await session.close()
  if (!(await storedAsSent(copies, id))) wrong.push("never sent")
  const text = textIn(server.doc).toString()
  const lost = typed.filter((key) => !text.includes(key)).length
  return { wrong, isLate, lost, checks, typed: typed.length }
}

test(
  "nothing counts as sent before it is, and nothing is lost",
  async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const results: Awaited<ReturnType<typeof round>>[] = []
    let left = ROUNDS
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (left-- > 0) results.push(await round())
      })
    )
    const seen = {
      wrong: results.flatMap(({ wrong }) => wrong),
      late: results.filter(({ isLate }) => isLate).length,
      lost: results.reduce((sum, { lost }) => sum + lost, 0),
      checks: results.reduce((sum, { checks }) => sum + checks, 0),
      typed: results.reduce((sum, { typed }) => sum + typed, 0),
    }
    console.log(`${ROUNDS} rounds:`, JSON.stringify(seen))
    expect(seen).toMatchObject({ wrong: [], late: 0, lost: 0 })
    // It did try. How often depends on how busy the computer is.
    expect(seen.checks).toBeGreaterThan(4 * ROUNDS)
    expect(seen.typed).toBeGreaterThan(10 * ROUNDS)
  },
  30_000 + ROUNDS * 2000
)

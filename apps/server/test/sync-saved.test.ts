import { setTimeout as sleep } from "node:timers/promises"

import type { ProjectId } from "@unitex/project-model"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { document, documentUpdate, projectMember } from "../src/schema.ts"
import { decodeSnapshot, hasSnapshot } from "../src/sync/yjs.ts"
import { Proxy } from "./proxy.ts"
import { startServer, type Person, type TestServer } from "./server.ts"
import { connect, newProject } from "./sync-client.ts"

/** Set this to try more often than is needed every time. */
const ROUNDS = Number(process.env["UNITEX_SYNC_ROUNDS"] ?? 8)
/** Each has people of its own, or they would use up what an account may do. */
const AT_ONCE = 8
const TYPING_MS = 2500

let server: TestServer
let port: number

beforeAll(async () => {
  server = await startServer()
  port = Number(new URL(await server.listen()).port)
})
afterAll(() => server.close())

const chance = (share: number) => Math.random() < share
const upTo = (max: number) => Math.floor(Math.random() * max)

/** One client that types while everything happens to it, and to the others. */
async function person(who: Person, project: ProjectId) {
  const line = await Proxy.start("127.0.0.1", port)
  line.delayMs = 25
  const doc = new Y.Doc()
  const text = doc.getText("notes")
  const client = connect(`ws://127.0.0.1:${line.port}`, who, project, doc)
  const { provider } = client
  const checks: Promise<void>[] = []
  const lost: string[] = []

  /** What the client has when it says that all is saved has to be stored. */
  provider.on("unsyncedChanges", ({ number }: { number: number }) => {
    if (number) return
    const has = decodeSnapshot(Y.encodeSnapshot(Y.snapshot(doc)))!
    const { length } = text
    checks.push(
      stored(project).then((there) => {
        if (!hasSnapshot(there, has)) {
          lost.push(`${length}, not ${there.getText("notes").length}`)
        }
      })
    )
  })

  const edit = () => {
    if (text.length && chance(0.3)) text.delete(upTo(text.length), 1)
    else text.insert(upTo(text.length + 1), "x")
  }
  // The first moments of a connection, which chance alone rarely meets.
  provider.on("open", () => {
    if (chance(0.5)) edit()
    for (let i = upTo(4); i > 0; i--) setTimeout(edit, Math.random() * 30)
  })

  return {
    ...client,
    lost,
    get shown() {
      return provider.synced ? provider.unsyncedChanges : null
    },
    async type(until: number) {
      while (Date.now() < until) {
        if (chance(0.02)) line.cut()
        if (chance(0.02)) {
          client.disconnect()
          for (let i = upTo(4); i > 0; i--) edit()
          await sleep(upTo(60))
          await client.connect()
        }
        if (chance(0.5)) edit()
        await sleep(upTo(chance(0.1) ? 300 : 25))
      }
    },
    async end() {
      client.destroy()
      line.close()
      await Promise.all(checks)
      return checks.length
    },
  }
}

/** Reads the database directly, as it is now. */
async function stored(project: string): Promise<Y.Doc> {
  // In this order, or something could be merged in between.
  const rows = await server.db
    .select()
    .from(documentUpdate)
    .where(eq(documentUpdate.projectId, project))
    .orderBy(documentUpdate.seq)
  const [row] = await server.db
    .select()
    .from(document)
    .where(eq(document.projectId, project))
  const doc = new Y.Doc()
  if (row?.state) Y.applyUpdate(doc, row.state)
  for (const { update } of rows) Y.applyUpdate(doc, update)
  return doc
}

interface Round {
  ann: Person
  ben: Person
  project: ProjectId
}

async function round({ ann, ben, project }: Round) {
  const people = [
    await person(ann, project),
    await person(ben, project),
    await person(ben, project),
  ]
  const setRole = (role: "editor" | "viewer") =>
    server.db
      .update(projectMember)
      .set({ role })
      .where(
        and(
          eq(projectMember.projectId, project),
          eq(projectMember.userId, ben.id)
        )
      )
  const until = Date.now() + TYPING_MS
  await Promise.all([
    ...people.map((one) => one.type(until)),
    (async () => {
      while (Date.now() < until) {
        await sleep(upTo(1500))
        await setRole(chance(0.5) ? "viewer" : "editor")
      }
      await setRole("editor")
    })(),
  ])

  const start = Date.now()
  const isQuiet = () => people.every(({ shown }) => shown === 0)
  while (!isQuiet() && Date.now() - start < 15_000) await sleep(10)
  await sleep(100)
  const result = {
    shown: people.map(({ shown }) => shown),
    closed: people.flatMap(({ closed }) => closed),
    same:
      new Set(people.map(({ doc }) => doc.getText("notes").toString())).size ===
      1,
    lost: people.flatMap(({ lost }) => lost),
    checks: 0,
  }
  for (const one of people) result.checks += await one.end()
  return result
}

test(
  "0 unsaved edits are shown when all are stored, never before",
  async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const lanes: Round[][] = []
    for (let i = 0; i < ROUNDS; i++) {
      const [first] = (lanes[i % AT_ONCE] ??= [])
      const ann = first?.ann ?? (await server.person("ann"))
      const ben = first?.ben ?? (await server.person("ben"))
      const project = await newProject(ann)
      await server.addMember(project, ben, "editor")
      lanes[i % AT_ONCE]!.push({ ann, ben, project })
    }

    const { transaction } = server.db
    vi.spyOn(server.db, "transaction").mockImplementation(async (...args) => {
      await sleep(upTo(30))
      if (chance(0.01)) throw new Error("The disk is full")
      return transaction.apply(server.db, args)
    })
    // Without it nobody is let in, and has to try again.
    const { getSession } = server.auth.api
    const refuse = async (...args: Parameters<typeof getSession>) => {
      if (chance(0.3)) throw new Error("The database does not answer")
      return getSession(...args)
    }
    server.auth.api.getSession = refuse as typeof getSession

    const results: Awaited<ReturnType<typeof round>>[] = []
    await Promise.all(
      lanes.map(async (lane) => {
        for (const one of lane) results.push(await round(one))
      })
    )
    const sum = (count: (result: (typeof results)[number]) => number) =>
      results.reduce((total, result) => total + count(result), 0)
    const seen = {
      zeros: sum(({ checks }) => checks),
      refused: sum(({ closed }) => closed.length),
      tooEarly: results.filter(({ lost }) => lost.length).length,
      never: results.filter(({ shown }) => shown.some((n) => n !== 0)).length,
      different: results.filter(({ same }) => !same).length,
    }
    console.log(`${results.length} rounds:`, seen)
    expect(seen).toMatchObject({ tooEarly: 0, never: 0, different: 0 })
    // It did try.
    expect(seen.zeros).toBeGreaterThan(5 * ROUNDS)
    expect(seen.refused).toBeGreaterThan(ROUNDS)
  },
  30_000 + ROUNDS * 5000
)

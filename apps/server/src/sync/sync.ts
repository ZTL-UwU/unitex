import type { IncomingMessage, Server } from "node:http"
import type { Duplex } from "node:stream"

import {
  openProject,
  projectIdSchema,
  takeSnapshot,
  type BlobStore,
  type ContentHash,
  type ProjectId,
  type SnapshotResult,
  type VersionId,
} from "@unitex/project-model"
import {
  closeCodes,
  syncPath,
  type Account,
  type CloseReason,
} from "@unitex/server-api"
import { and, gt, inArray } from "drizzle-orm"
import { WebSocketServer, type WebSocket } from "ws"

import { sessionOf, type Auth } from "../accounts.ts"
import type { Config } from "../config.ts"
import { logError, type Database } from "../database.ts"
import { projectBlobs } from "../files.ts"
import { isFromOwnPage, noProject, RequestError } from "../http.ts"
import { requireAccess } from "../projects.ts"
import { project, projectMember, session } from "../schema.ts"
import { Budget, costOfBytes, costOfTime } from "./budget.ts"
import { DocumentGone, hasContent } from "./documents.ts"
import { Connection, MAX_MESSAGE_BYTES } from "./connection.ts"
import { createHistoryKeeper, type HistoryAnswer } from "./history.ts"
import { Room } from "./room.ts"
import { createVisits, type VisitColumns } from "./visits.ts"
import { decodeSnapshot, hashesIn, hasSnapshot } from "./yjs.ts"

const MAX_CONNECTIONS_PER_ACCOUNT = 20
const MAX_CONNECTIONS_PER_PROJECT = 100

/** How long someone who lost their access can still be there. */
const CHECK_ACCESS_MS = 2000
/**
 * How long after the last thing that someone did we stop asking, so that a
 * database can sleep while projects are only open. What someone does then waits
 * until we have asked again.
 */
const QUIET_MS = 60_000
/** How long the database may take to say who they are. */
const ANSWER_MS = 3000
/** How long people may stay while the database does not answer. */
const MAX_UNCHECKED_MS = 5000
/** Each client asks for the project then, so changes in this time are one. */
const COLLECT_NEWS_MS = 1000
/** How long an account may owe the server before it is turned away. */
const MAX_DEBT_MS = 10_000
/** The provider gives up after 30 seconds without a message. */
const PING_MS = 10_000
/** How long storing may take after a stop signal. */
const STORE_MS = 5000
/** How long the other side may take to agree to the end of a connection. */
const CLOSE_MS = 3000

/** Rejects if it takes longer. What `work` does then has no effect. */
const inTime = <T>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const late = () => reject(new Error("The database does not answer"))
    const timer = setTimeout(late, ANSWER_MS)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })

function newPromise() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

export interface SyncOptions {
  config: Pick<Config, "origin">
  db: Database
  auth: Auth
  blobs: BlobStore
  quietMs?: number
  /** Instead of `MAX_HISTORY_BYTES`. */
  maxHistoryBytes?: number
}

const sourceOf = (project: ProjectId) => ({ project, kind: "source" }) as const

export type Sync = ReturnType<typeof createSync>

/** Lets people edit projects together. The parts of the server use it too. */
export function createSync(options: SyncOptions) {
  const { config, db, auth, blobs, quietMs = QUIET_MS } = options
  const history = createHistoryKeeper(db, options.maxHistoryBytes)
  const visits = createVisits(db)
  const rooms = new Map<ProjectId, Room>()
  const connections = new Map<Connection, ProjectId>()
  /** By account. Kept, or coming back would be a way to get a new one. */
  const budgets = new Map<string, Budget>()
  /** By account: the end of what it last asked of a history. */
  const reading = new Map<string, Promise<unknown>>()
  /** The projects whose people soon hear that something changed. */
  const news = new Map<ProjectId, NodeJS.Timeout>()
  let isStopping = false

  // The types of `ws` do not know this option yet.
  const closing = { closeTimeout: CLOSE_MS }
  const servers = {
    accepted: new WebSocketServer({
      noServer: true,
      maxPayload: MAX_MESSAGE_BYTES,
      ...closing,
    }),
    // They only get to know why, and can send nothing that takes up memory.
    refused: new WebSocketServer({
      noServer: true,
      maxPayload: 1024,
      ...closing,
    }),
  }

  function roomOf(id: ProjectId): Room {
    let room = rooms.get(id)
    if (!room) {
      room = new Room({
        db,
        key: sourceOf(id),
        onMerged: () => history.foldIfLarge(sourceOf(id)),
        onEnd: () => rooms.delete(id),
      })
      rooms.set(id, room)
    }
    return room
  }

  function budgetOf(account: string): Budget {
    let budget = budgets.get(account)
    if (!budget) budgets.set(account, (budget = new Budget()))
    return budget
  }

  /** Waits until an account may have more work done, unless it owes too much. */
  async function turnOf(account: string): Promise<Budget> {
    const budget = budgetOf(account)
    if (budget.waitMs > MAX_DEBT_MS) {
      const seconds = Math.ceil(budget.waitMs / 1000)
      throw new RequestError("too-many-requests", "Try again later", seconds)
    }
    await budget.available()
    return budget
  }

  /** Opens a document for work on the server, whether or not people have it. */
  async function withRoom<T>(
    id: ProjectId,
    work: (room: Room) => Promise<T>
  ): Promise<T> {
    const room = roomOf(id)
    room.enter()
    try {
      return await work(room)
    } finally {
      room.leave()
    }
  }

  // ---- Who may connect ----

  async function admit(headers: Headers, id: ProjectId | undefined) {
    try {
      const found = await sessionOf(auth, headers)
      if (!found) return "signed-out"
      if (!id) return "no-access"
      const role = await requireAccess(db, id, found.account.id, "read")
      return { project: id, session: found.id, account: found.account, role }
    } catch (error) {
      if (error instanceof RequestError) return "no-access"
      logError("Cannot check who opens a connection", error)
      return "try-again"
    }
  }

  /** Whether someone has the project open, in any window. */
  const isThere = (id: ProjectId, account: string) =>
    [...connections].some(
      ([connection, project]) =>
        project === id && connection.account.id === account
    )

  function isFull(id: ProjectId, account: Account): boolean {
    let inProject = 0
    let ofAccount = 0
    for (const [connection, project] of connections) {
      if (project === id) inProject++
      if (connection.account.id === account.id) ofAccount++
    }
    return (
      inProject >= MAX_CONNECTIONS_PER_PROJECT ||
      ofAccount >= MAX_CONNECTIONS_PER_ACCOUNT
    )
  }

  async function upgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> {
    // Until `ws` takes over. It may break off at any time.
    const ignore = () => {}
    socket.on("error", ignore)
    const reject = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)

    const { pathname } = new URL(request.url ?? "/", config.origin)
    const [, given] = pattern.exec(pathname) ?? []
    if (given === undefined) return void reject("404 Not Found")
    const headers = new Headers()
    for (const name of ["origin", "cookie", "authorization"]) {
      const value = request.headers[name]
      if (typeof value === "string") headers.set(name, value)
    }
    if (!isFromOwnPage(headers, config.origin))
      return void reject("403 Forbidden")

    const id = projectIdSchema.safeParse(given).data
    const person = await inTime(admit(headers, id)).catch(
      () => "try-again" as const
    )
    if (socket.destroyed) return
    socket.off("error", ignore)

    const refuse = (reason: CloseReason) =>
      servers.refused.handleUpgrade(request, socket, head, (webSocket) => {
        webSocket.on("error", ignore)
        webSocket.close(closeCodes[reason], reason)
      })
    if (isStopping) return refuse("try-again")
    if (typeof person === "string") return refuse(person)
    const budget = budgetOf(person.account.id)
    if (isFull(person.project, person.account) || budget.waitMs > MAX_DEBT_MS) {
      return refuse("too-many")
    }
    servers.accepted.handleUpgrade(request, socket, head, (webSocket) => {
      const { project: id, account } = person
      const room = roomOf(id)
      const connection: Connection = new Connection({
        socket: webSocket,
        room,
        ...person,
        budget,
        onWork: work,
        onClose: () => {
          connections.delete(connection)
          if (isThere(id, account.id)) return
          visits.end(id, account.id, async () => {
            // Their own last edits belong to the visit.
            await room.stored().catch(() => {})
            return room.storedSeq
          })
        },
      })
      if (!isThere(id, account.id)) visits.begin(id, account.id)
      connections.set(connection, id)
      void work()
    })
  }

  // ---- Who may stay ----

  /**
   * Asks the database again about everyone who is connected. Whatever ended
   * their access left its mark there, also if another process did it, and time
   * alone ends sessions.
   */
  async function checkAccess(): Promise<void> {
    const open = [...connections]
    if (!open.length) return
    const { aliveIds, existingIds, roles } = await inTime(readAccess(open))
    for (const [connection, id] of open) {
      const role = roles.get(`${id} ${connection.account.id}`)
      if (!aliveIds.has(connection.session)) connection.close("signed-out")
      else if (!existingIds.has(id)) connection.close("project-deleted")
      else if (!role) connection.close("no-access")
      else connection.setRole(role)
    }
  }

  async function readAccess(open: [Connection, ProjectId][]) {
    const projects = [...new Set(open.map(([, id]) => id))]
    const sessions = [
      ...new Set(open.map(([connection]) => connection.session)),
    ]
    const people = [
      ...new Set(open.map(([connection]) => connection.account.id)),
    ]

    const alive = await db
      .select({ id: session.id })
      .from(session)
      .where(
        and(inArray(session.id, sessions), gt(session.expiresAt, new Date()))
      )
    const members = await db
      .select()
      .from(projectMember)
      .where(
        and(
          inArray(projectMember.projectId, projects),
          inArray(projectMember.userId, people)
        )
      )
    // Last, so that a project is not taken for one without members.
    const existing = await db
      .select({ id: project.id })
      .from(project)
      .where(inArray(project.id, projects))

    return {
      aliveIds: new Set(alive.map(({ id }) => id)),
      existingIds: new Set(existing.map(({ id }) => id)),
      roles: new Map(
        members.map((row) => [`${row.projectId} ${row.userId}`, row.role])
      ),
    }
  }

  let timer: NodeJS.Timeout
  let checkedAt = Date.now()
  let couldCheck = true
  /** Set while we do not know who may stay, because we stopped asking. */
  let unknown: { promise: Promise<void>; resolve: () => void } | undefined
  /** Someone waits for the end of that. */
  let isAwaited = false
  const nobodyIsUnknown = () => {
    unknown?.resolve()
    unknown = undefined
    isAwaited = false
  }
  let checking: Promise<void> | undefined
  /** One at a time, or an old answer could arrive last. Never rejects. */
  const check = () =>
    (checking ??= checkAccess()
      .then(
        () => {
          checkedAt = Date.now()
          couldCheck = true
          nobodyIsUnknown()
        },
        (error: unknown) => {
          if (couldCheck) logError("Cannot check who may stay", error)
          couldCheck = false
          if (Date.now() - checkedAt < MAX_UNCHECKED_MS) return
          // Without the database nobody can save anything either.
          for (const connection of [...connections.keys()]) {
            connection.close("try-again")
          }
          nobodyIsUnknown()
        }
      )
      .finally(() => (checking = undefined)))

  /** When someone last did something. */
  let workedAt = Date.now()
  /**
   * Call this when someone does something. If it answers with a promise, nobody
   * may send or get anything before that. Never rejects.
   */
  function work(): Promise<void> | undefined {
    workedAt = Date.now()
    if (!unknown) return undefined
    if (!isAwaited) {
      isAwaited = true
      // The database gets as long to wake up as it may be away.
      checkedAt = Date.now()
      void check()
    }
    return unknown.promise
  }

  const keepChecking = () => {
    timer = setTimeout(() => {
      if (!isAwaited && Date.now() - workedAt > quietMs) {
        unknown ??= newPromise()
        return keepChecking()
      }
      void check().then(() => {
        if (!isStopping) keepChecking()
      })
    }, CHECK_ACCESS_MS).unref()
  }
  keepChecking()
  const pinging = setInterval(() => {
    for (const connection of [...connections.keys()]) connection.ping()
  }, PING_MS).unref()

  return {
    /** Answers all WebSockets of the server. */
    attach(server: Pick<Server, "on">): void {
      server.on("upgrade", (request, socket, head) => {
        upgrade(request, socket, head).catch((error: unknown) => {
          logError("A connection failed", error)
          socket.destroy()
        })
      })
    },

    /** Someone changed something that can end the access of others. */
    accessMayHaveChanged(): void {
      void work()
    },

    /** Forgets what it noted about the history of a deleted project. */
    projectDeleted(id: ProjectId): void {
      history.forget(sourceOf(id))
    },

    /** Tells everyone who has the project open, such as after a new name. */
    projectChanged(id: ProjectId): void {
      if (news.has(id)) return
      const tell = () => {
        news.delete(id)
        for (const [connection, project] of connections) {
          if (project === id) connection.projectChanged()
        }
      }
      news.set(id, setTimeout(tell, COLLECT_NEWS_MS).unref())
    },

    /** Gives a new project its first content. `read` gets it from the client. */
    async fill(
      id: ProjectId,
      account: string,
      read: () => Promise<Uint8Array>
    ): Promise<void> {
      const filled = () =>
        new RequestError("already-filled", "The project has content already")
      const budget = await turnOf(account)
      if (await hasContent(db, sourceOf(id))) throw filled()
      const content = await read()
      await work()
      if (isStopping) {
        throw new RequestError("storage-unavailable", "The server is stopping")
      }
      await withRoom(id, async (room) => {
        while (!room.isReady) await room.ready()
        const start = performance.now()
        const result = room.fill(content, { account: { id: account } })
        budget.spend(costOfTime(performance.now() - start))
        if (result === "already-filled") throw filled()
        if (result === "refused") {
          throw new RequestError(
            "invalid-request",
            "Not a whole project that this server can open"
          )
        }
        await room.stored()
      }).catch((error: unknown) => {
        throw error instanceof DocumentGone ? noProject() : error
      })
    },

    /**
     * The files of a project, once the server has all edits that a client had
     * when it made `snapshot` with `Y.encodeSnapshot(Y.snapshot(doc))`. There
     * can be later ones too. Null if some do not arrive in time. Rejects if the
     * bytes are not a snapshot.
     */
    async snapshotWith(
      id: ProjectId,
      snapshot: Uint8Array,
      timeoutMs: number
    ): Promise<SnapshotResult | null> {
      const wanted = decodeSnapshot(snapshot)
      if (!wanted) throw new RequestError("invalid-request", "Not a snapshot")
      return withRoom(id, async (room) => {
        const hasAll = () => room.isReady && hasSnapshot(room.current, wanted)
        if (!(await room.until(hasAll, timeoutMs))) return null
        return room.read(async (doc) => {
          const opened = openProject(doc)
          if (!opened.ok) return { ok: false, problem: "meta", problems: [] }
          // It reads the document before its first `await`.
          const files = takeSnapshot(
            opened.project,
            projectBlobs(db, blobs, id)
          )
          opened.project.close()
          return files
        })
      })
    },

    /**
     * The binary files that a project or its history refers to, for finding
     * those that nothing uses. Rejects if it cannot tell, and then none may be
     * deleted.
     */
    async filesOf(id: ProjectId): Promise<Set<ContentHash>> {
      const now = await withRoom(id, (room) =>
        room.read((doc) => {
          const opened = openProject(doc)
          if (opened.ok) opened.project.close()
          // Such as one from a later version of the server.
          else if (opened.problem.type !== "no-meta") {
            throw new Error(`Cannot read project ${id}: ${opened.problem.type}`)
          }
          return hashesIn(doc)
        })
      )
      return new Set([...now, ...(await history.files(sourceOf(id)))])
    },

    /** The end of someone's visit before this one, see `createVisits`. */
    lastVisit: visits.last,

    /**
     * The history after a number, or if that is null, what people may see who
     * only read the project.
     */
    async historyParts(
      id: ProjectId,
      account: string,
      after: number | null,
      visit?: VisitColumns
    ): Promise<HistoryAnswer> {
      const read = async () => {
        const budget = await turnOf(account)
        const key = sourceOf(id)
        // As it happens, so what fails or breaks off is paid for as well.
        const onWork = (ms: number) => budget.spend(costOfTime(ms))
        budget.spend(1)
        const answer =
          after === null
            ? await history.partsForReaders(key, onWork)
            : await history.parts(
                key,
                after,
                { account, lastVisit: await visits.last(id, account, visit) },
                onWork
              )
        budget.spend(costOfBytes(answer.bytes))
        return answer
      }
      // One after the other, or many at once would all find something left.
      const before = reading.get(account) ?? Promise.resolve()
      const answer = before.then(read)
      const end = answer
        .catch(() => {})
        .then(() => {
          if (reading.get(account) === end) reading.delete(account)
        })
      reading.set(account, end)
      return answer
    },

    /** Names a moment, or with null everything up to now. */
    async nameVersion(
      id: ProjectId,
      account: string,
      version: { id: VersionId; name: string; seq: number | null }
    ) {
      // Without a room, everything is stored.
      await rooms
        .get(id)
        ?.stored()
        .catch((error: unknown) => {
          throw error instanceof DocumentGone ? noProject() : error
        })
      return history.nameVersion(sourceOf(id), account, version)
    },

    /** Resolves when no visit and no folding is left to be written. */
    async settled(): Promise<void> {
      await visits.settled()
      await history.settled()
    },

    /** Stores everything, then ends all connections. */
    async close(): Promise<void> {
      isStopping = true
      clearTimeout(timer)
      clearInterval(pinging)
      for (const timer of news.values()) clearTimeout(timer)
      const open = [...connections.keys()]
      for (const connection of open) connection.stopReading()
      // If one fails, it has closed its connections already.
      await Promise.allSettled(
        [...rooms.values()].map((room) => room.settle(STORE_MS))
      )
      const left = [...servers.accepted.clients].map(
        (socket: WebSocket) =>
          new Promise((resolve) => socket.once("close", resolve))
      )
      for (const connection of open) connection.close("try-again")
      await Promise.all(left)
      // Nobody is left to ask about, and someone may still wait for that.
      nobodyIsUnknown()
      await Promise.all([visits.settled(), history.stop()])
    },
  }
}

const pattern = new RegExp(`^${syncPath("([^/]+)" as ProjectId)}$`)

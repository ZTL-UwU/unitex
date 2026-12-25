import {
  exportFiles,
  openStoredProject,
  type ProjectStorage,
  type Bytes,
  type ExportedFile,
  type ProjectId,
  type ProjectPath,
} from "@unitex/project-model"
import type { Account } from "@unitex/server-api"
import * as Y from "yjs"
import { z } from "zod"

import { deleteDatabase } from "../indexeddb.ts"
import { fileNameOf } from "../device-files.ts"
import { listChanged } from "../projects.ts"
import { packZip } from "../zip.ts"
import {
  forgetAccount,
  PATIENCE_MS,
  within,
  type ServerConnection,
} from "./connection.ts"
import {
  canSend,
  copiesName,
  keepOnlyUnsent,
  openCopies,
  type CopiedProject,
  type OfflineCopies,
} from "./copies.ts"
import { takePending, withLeftOver } from "./left-over.ts"
import {
  openServerDocument,
  type ServerDocument,
  type ServerHome,
  type ServerSync,
} from "./server-document.ts"

type Known = Pick<Account, "id" | "email">
type Entry = z.infer<typeof knownSchema>[number]

const KEY = "unitex-offline-copies"
const knownSchema = z
  .array(
    z.object({
      server: z.string(),
      id: z.string(),
      /** They signed out, so nothing of it is to be kept. */
      isOver: z.boolean(),
      /** When they were last seen here, so another one after them differs. */
      since: z.number(),
    })
  )
  .catch([])

/** The offline copies of the accounts that were signed in in this browser. */
export interface AccountCopies {
  /** What projects of this account need to open. */
  homeOf(account: Known): ServerHome
  /**
   * Sends what is still here to the server, one project after the other. Says
   * whether nothing is left to send.
   */
  sendUnsent(account: Known): Promise<boolean>
  /**
   * What would be lost if this account signed out now. Waits a moment for what
   * is on its way.
   */
  unsentOf(account: Known): Promise<UnsentWork>
  /** All files of these projects as they are here, in one zip. */
  download(
    account: Known,
    projects: readonly CopiedProject[]
  ): Promise<{ zip: Bytes; missing: string[] }>
  /**
   * Signs out and deletes everything of the account from this device.
   * `onSignedOut` runs before windows hear of it.
   */
  signOut(account: Known, onSignedOut?: () => Promise<void>): Promise<void>
  /** Whether something is unsent of someone who is not signed in any more. */
  isWaiting(): Promise<boolean>
  /** Lets go of the databases, for `forgetServer`. */
  close(): Promise<void>
}

export interface UnsentWork {
  projects: CopiedProject[]
  /** A window did not answer, so there may be more in it. */
  isSilent: boolean
}

/** How long signing out waits for the server to confirm the last edits. */
const LAST_EDITS_MS = 4000
const SEND_MS = 60_000
/** For another window to store and answer. One that sleeps never does. */
const ANSWER_MS = 3000
/** For the disk. After that, an edit counts as not stored. */
const STORE_MS = 1500
/** Before looking again whether everything has been sent. */
const AGAIN_MS = 200
const SWEEP_AGAIN_MS = 10_000

/** A project that is open in a window and has unsent changes. */
interface OpenUnsent extends Pick<
  CopiedProject,
  "id" | "name" | "role" | "isLost"
> {
  /** All of it, if some is nowhere but in that window. */
  unstored: Uint8Array | null
}
type Message =
  | { type: "ask"; question: string; account: string }
  | { type: "answer"; question: string; window: string; unsent: OpenUnsent[] }

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** The next change of the project's sync or files, or a while. */
const nextChange = (sync: ServerSync) =>
  new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      for (const stop of stops) stop()
      resolve()
    }
    const timer = setTimeout(finish, 2000)
    const stops = [sync.subscribe(finish), sync.files.subscribe(finish)]
  })

/** Stays until the server has everything, or can never get the rest. */
async function untilSent(session: ServerDocument, isOver: () => boolean) {
  const { sync } = session
  const until = Date.now() + SEND_MS
  while (Date.now() < until && !isOver()) {
    const changed = nextChange(sync)
    const { isReadOnly, end, isSending, isStuck } = sync.getState()
    if (isReadOnly || end || !(await sync.checkUnsent())) return
    // Only what was refused is left, or what nobody can add. An error that
    // passes is no reason to stop.
    const { uploadProblems } = sync.files.getState()
    const isRefused = uploadProblems.every(({ isFinal }) => isFinal)
    const isLeft = uploadProblems.length > 0 || isStuck
    if (isLeft && isRefused && !isSending) return
    await changed
  }
}

export function accountCopies(
  server: ServerConnection,
  {
    onRemoved,
    onAllRemoved,
  }: {
    /** This device has nothing of a project any more. */
    onRemoved?: (project: ProjectId) => void
    /** The same for all projects of the server, because someone signed out. */
    onAllRemoved?: () => void
  } = {}
): AccountCopies {
  const homes = new Map<string, ServerHome>()
  let isClosed = false

  const isOf =
    (id: string) =>
    (known: Entry): boolean =>
      known.server === server.origin && known.id === id
  const entryOf = (id: string) => readEntries().find(isOf(id))
  function write(id: string, entry: Entry | null) {
    if (isClosed) return
    const others = readEntries().filter((known) => !isOf(id)(known))
    writeEntries(entry ? [...others, entry] : others)
  }
  const knownHere = () =>
    readEntries().filter((known) => known.server === server.origin)
  const isSignedIn = (id: string) => server.getState().account?.id === id

  /** Asked before each connection, as the browser can have another cookie. */
  async function admit({ id }: Known) {
    // What the two would say to each other is not known.
    if (server.getState().status === "outdated") return "unreachable"
    try {
      const { account } = await within(PATIENCE_MS, server.client.getSession())
      if (account?.id === id) {
        if (server.getState().status !== "ready") void server.refresh()
        return "ok"
      }
      void server.refresh()
      return "signed-out"
    } catch {
      return "unreachable"
    }
  }

  /**
   * Only for who is signed in. A window that still shows someone who signed
   * out gets a home without a database, so that nothing creates it again.
   */
  function homeOf(account: Known): ServerHome {
    const { id } = account
    const known = homes.get(id)
    if (known && !known.copies.storage.isGone()) return known
    const copies = openCopies(server.origin, account, onRemoved)
    const home: ServerHome = {
      client: server.client,
      socket: server.socket,
      copies,
      origin: server.origin,
      admit: () => admit(account),
      open: new Map(),
    }
    // Signed out in another window, which this one may not have heard of yet.
    // The entry goes together with the database.
    const entry = entryOf(id)
    const isOver = entry ? entry.isOver : known !== undefined
    if (!isSignedIn(id) || isOver || isClosed) {
      copies.storage.close()
      return known ?? home
    }
    homes.set(id, home)
    write(id, {
      server: server.origin,
      id,
      isOver: false,
      since: Date.now(),
    })
    return home
  }

  /** Accounts that are just signing out in this window. */
  const leaving = new Set<string>()

  /**
   * Of accounts that are not signed in, only what is unsent stays, and nothing
   * of those that signed out. Nothing else deletes a database. It can wait for
   * windows that are closing, so it looks again whether they came back.
   */
  async function sweep() {
    clearTimeout(sweepTimer)
    for (const { id, since } of knownHere()) {
      if (leaving.has(id) || entryOf(id)?.isOver) {
        // Also if they are signed in again. Until this is done, they get no
        // database. Another window that has not heard of it may have written
        // over the entry, so `leaving` counts as well.
        await deleteDatabase(copiesName(server.origin, id))
        write(id, null)
        onAllRemoved?.()
        if (isSignedIn(id)) listChanged()
        continue
      }
      const isStill = () => !isSignedIn(id) && entryOf(id)?.since === since
      if (!isStill()) continue
      const copies = openCopies(server.origin, { id }, onRemoved)
      const left = await keepOnlyUnsent(copies, isStill)
      copies.storage.close()
      if (!isStill()) continue
      if (left === "nothing") write(id, null)
      if (left === "open")
        sweepTimer = setTimeout(() => void sweepSoon(), SWEEP_AGAIN_MS)
    }
  }
  let sweepTimer: ReturnType<typeof setTimeout> | undefined
  /** One after the other, and each looks at who is signed in then. */
  let sweeping: Promise<void> = Promise.resolve()
  const sweepSoon = () => (sweeping = sweeping.then(sweep).catch(console.warn))

  const follow = () => {
    const { status, account } = server.getState()
    for (const [id, { copies }] of homes) {
      if (id === account?.id) continue
      homes.delete(id)
      const entry = entryOf(id)
      // Their windows still store what they have, and then close.
      if (entry && !entry.isOver) continue
      copies.storage.close()
      // This window may have opened the database once more after another one
      // deleted it.
      write(id, { server: server.origin, id, isOver: true, since: Date.now() })
    }
    if (status === "ready") void sweepSoon()
  }
  const stopFollowing = server.subscribe(follow)
  follow()

  const listUnsent = async (copies: OfflineCopies) =>
    (await copies.list()).filter(({ hasUnsent }) => hasUnsent)

  /**
   * What is unsent of what is open in this window. It is stored first, so that
   * whoever reads the database next finds it there.
   */
  async function unsentHere(account: string): Promise<OpenUnsent[]> {
    const sessions = [...(homes.get(account)?.open ?? [])]
    const all = await Promise.all(
      sessions.map(async ([id, session]) => {
        const { sync, save, getSaveProblem, project } = session
        const saved = Promise.race([save(), wait(STORE_MS)]).catch(() => false)
        const isStored = (await saved) === true && !getSaveProblem()
        if (!(await sync.checkUnsent())) return []
        const { name, role, end } = sync.getState()
        const isLost = end === "no-access" || end === "project-deleted"
        const waiting = sync.getWaiting()
        const state = Y.encodeStateAsUpdate(project.doc)
        const all = waiting ? Y.mergeUpdates([state, waiting]) : state
        const unstored = isStored ? null : all
        return [{ id, name, role, isLost, unstored }]
      })
    )
    return all.flat()
  }

  /** Held for as long as this window is there, so that others wait for it. */
  const windowLock = `unitex-window ${server.origin} `
  const thisWindow = crypto.randomUUID()
  const questions = new Map<
    string,
    (window: string, unsent: OpenUnsent[]) => void
  >()
  const channel = new BroadcastChannel(`unitex-unsent ${server.origin}`)
  const post = (message: Message) => channel.postMessage(message)
  channel.onmessage = async ({ data }: MessageEvent<Message>) => {
    const { question } = data
    if (data.type === "answer") {
      return questions.get(question)?.(data.window, data.unsent)
    }
    const unsent = await unsentHere(data.account)
    post({ type: "answer", question, window: thisWindow, unsent })
  }
  navigator.locks
    .request(windowLock + thisWindow, () => new Promise(() => {}))
    .catch(console.warn)

  /**
   * Asks all windows. Then the database has everything that it can have. Those
   * in `silent` did not answer before, so nothing waits for them once more.
   * Afterwards it has those that did not answer now.
   */
  async function askWindows(
    account: string,
    silent: Set<string>
  ): Promise<OpenUnsent[]> {
    const { held = [] } = await navigator.locks.query()
    const missing = new Set(
      held.flatMap(({ name = "" }) =>
        name.startsWith(windowLock) ? [name.slice(windowLock.length)] : []
      )
    )
    missing.delete(thisWindow)
    const question = crypto.randomUUID()
    const found: OpenUnsent[] = []
    const answered = new Promise<void>((done) => {
      const look = () => {
        if ([...missing].every((window) => silent.has(window))) done()
      }
      questions.set(question, (window, unsent) => {
        found.push(...unsent)
        missing.delete(window)
        look()
      })
      look()
    })
    post({ type: "ask", question, account })
    const here = await unsentHere(account)
    await Promise.race([answered, wait(ANSWER_MS)])
    questions.delete(question)
    silent.clear()
    for (const window of missing) silent.add(window)
    return [...here, ...found]
  }
  /** From the last question, for the download. One for each window. */
  let unstored = new Map<ProjectId, Uint8Array[]>()

  /** Every window can have something that neither another nor the disk has. */
  async function openWithUnstored(
    id: ProjectId,
    { documents }: ProjectStorage
  ) {
    const inWindows = unstored.get(id) ?? []
    const updates = await documents.load(id).then(
      (stored) => stored.updates,
      (error: unknown) => {
        console.warn("The offline copy could not be read:", error)
        return []
      }
    )
    const whole = openStoredProject([...updates, ...inWindows])
    if (whole.ok) return whole.project
    // What the disk has may be damaged.
    const rest = openStoredProject(inWindows)
    return rest.ok ? rest.project : null
  }

  async function listAllUnsent(home: ServerHome, silent: Set<string>) {
    const open = await askWindows(home.copies.account.id, silent)
    const unsent = await listUnsent(home.copies).catch(
      (error: unknown): CopiedProject[] => {
        console.warn("The offline copies could not be read:", error)
        return []
      }
    )
    unstored = new Map()
    for (const { id, name, role, isLost, unstored: update } of open) {
      if (update) unstored.set(id, [...(unstored.get(id) ?? []), update])
      if (unsent.some((project) => project.id === id)) continue
      const [isHere, hasUnsent] = [true, true]
      const times = { createdAt: 0, updatedAt: 0 }
      unsent.push({ id, name, role, ...times, isHere, hasUnsent, isLost })
    }
    return unsent
  }

  async function send(home: ServerHome, id: ProjectId) {
    // A second session here would only get in the way of the first.
    const shown = home.open.get(id)
    if (shown) await untilSent(shown, () => home.open.get(id) !== shown)
    if (home.open.has(id)) return
    const opened = await openServerDocument(home, id, { isShown: false })
    if (!opened.ok) return
    await untilSent(opened.session, () => home.open.has(id))
    await opened.session.close()
  }

  const sendUnsent = (account: Known): Promise<boolean> =>
    // One window is enough.
    navigator.locks.request(
      `unitex-sending ${copiesName(server.origin, account.id)}`,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return false
        const home = homeOf(account)
        const unsent = (await listUnsent(home.copies)).filter(canSend)
        for (const { id } of unsent) await send(home, id)
        if (unsent.length === 0) return true
        listChanged()
        return !(await listUnsent(home.copies)).some(canSend)
      }
    )

  return {
    homeOf,
    sendUnsent,
    async unsentOf(account) {
      const home = homeOf(account)
      void sendUnsent(account).catch(console.warn)
      const end = Date.now() + LAST_EDITS_MS
      const silent = new Set<string>()
      for (;;) {
        const projects = await listAllUnsent(home, silent)
        const canWait = server.getState().status === "ready" && Date.now() < end
        if (!projects.some(canSend) || !canWait) {
          return { projects, isSilent: silent.size > 0 }
        }
        await wait(AGAIN_MS)
      }
    },
    async download(account, projects) {
      const { storage } = homeOf(account).copies
      const files: ExportedFile[] = []
      const missing: string[] = []
      const names = new Set<string>()
      for (const { id, name } of projects) {
        const opened = await openWithUnstored(id, storage)
        if (!opened) {
          missing.push(name)
          continue
        }
        const { files: known, problems } = await exportFiles(
          opened,
          storage.blobs
        )
        const own = withLeftOver(known, takePending(opened.doc))
        opened.doc.destroy()
        let folder = projects.length > 1 ? `${fileNameOf(name)}/` : ""
        for (let i = 2; names.has(folder.toLowerCase()); i++) {
          folder = `${fileNameOf(name)} ${i}/`
        }
        names.add(folder.toLowerCase())
        const placed = (path: string) => `${folder}${path}` as ProjectPath
        files.push(...own.map((file) => ({ ...file, path: placed(file.path) })))
        missing.push(...problems.map(({ path }) => placed(path)))
      }
      return { zip: await packZip(files), missing }
    },
    async signOut(account, onSignedOut) {
      const { id } = account
      await server.client.signOut()
      leaving.add(id)
      try {
        // First, in case this page ends before the rest is done.
        write(id, {
          server: server.origin,
          id,
          isOver: true,
          since: Date.now(),
        })
        await onSignedOut?.()
        homes.get(id)?.copies.storage.close()
        server.signedOut()
        await sweepSoon()
      } finally {
        leaving.delete(id)
      }
      await server.refresh()
    },
    async isWaiting() {
      await sweeping
      // Not from the last sweep: without the server, there is none.
      for (const { id, isOver } of knownHere()) {
        if (isOver || isSignedIn(id)) continue
        const copies = openCopies(server.origin, { id })
        try {
          if ((await listUnsent(copies)).length > 0) return true
        } catch (error) {
          console.warn("The offline copies could not be read:", error)
          return true
        } finally {
          copies.storage.close()
        }
      }
      return false
    },
    async close() {
      isClosed = true
      stopFollowing()
      clearTimeout(sweepTimer)
      channel.close()
      await sweeping
      for (const { copies } of homes.values()) copies.storage.close()
    },
  }
}

/**
 * Removes a server and then everything on this device that is from there, also
 * what is unsent. The window can end before that is done, so it is written down
 * for `finishForgetting`.
 */
export async function forgetServer(
  origin: string,
  remove: () => Promise<void>
): Promise<void> {
  setGone(origin, true)
  try {
    await remove()
  } catch (error) {
    setGone(origin, false)
    throw error
  }
  await deleteAllOf(origin)
}

/**
 * Call it when the app starts, and before a server is added again. It deletes
 * only what someone removed. A list of servers can also be empty because it
 * could not be read, and unsent edits must outlive that.
 */
export async function finishForgetting(
  known: readonly string[]
): Promise<void> {
  for (const origin of readGone()) {
    if (known.includes(origin)) setGone(origin, false)
    else await deleteAllOf(origin)
  }
}

async function deleteAllOf(origin: string): Promise<void> {
  for (const { server, id } of readEntries()) {
    if (server !== origin) continue
    await deleteDatabase(copiesName(server, id))
    writeEntries(
      readEntries().filter((it) => it.server !== server || it.id !== id)
    )
  }
  forgetAccount(origin)
  setGone(origin, false)
}

const GONE_KEY = "unitex-servers-gone"

function readGone(): string[] {
  try {
    const gone: unknown = JSON.parse(localStorage.getItem(GONE_KEY) ?? "[]")
    return z.array(z.string()).parse(gone)
  } catch {
    return []
  }
}

function setGone(origin: string, isGone: boolean): void {
  const others = readGone().filter((it) => it !== origin)
  const gone = isGone ? [...others, origin] : others
  try {
    if (gone.length > 0) localStorage.setItem(GONE_KEY, JSON.stringify(gone))
    else localStorage.removeItem(GONE_KEY)
  } catch (error) {
    console.warn(error)
  }
}

function readEntries(): Entry[] {
  try {
    return knownSchema.parse(JSON.parse(localStorage.getItem(KEY) ?? "[]"))
  } catch {
    return []
  }
}

function writeEntries(entries: readonly Entry[]): void {
  try {
    if (entries.length > 0) localStorage.setItem(KEY, JSON.stringify(entries))
    else localStorage.removeItem(KEY)
  } catch (error) {
    console.warn(error)
  }
}

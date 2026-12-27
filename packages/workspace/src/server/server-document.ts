import type { HocuspocusProvider } from "@hocuspocus/provider"
import {
  openProject,
  type BlobStore,
  type ContentHash,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import {
  ApiError,
  can,
  PROJECT_CHANGED,
  syncPath,
  type Client,
  type Project,
  type Role,
} from "@unitex/server-api"
import * as Y from "yjs"

import {
  keepDocument,
  type DocumentSession,
  type OpenDocumentProblem,
} from "../document-session.ts"
import { createStore, type Store } from "../store.ts"
import type { ProjectMemoryPlace } from "../device-state.ts"
import {
  addUpdate,
  hasUpdate,
  isConfirmed,
  nothingConfirmed,
} from "./confirmed.ts"
import { PATIENCE_MS, within } from "./connection.ts"
import type { OfflineCopies } from "./copies.ts"
import { createLink, type Admission, type LinkEnd } from "./link.ts"
import { createServerFiles, type ServerFiles } from "./server-files.ts"
import type { SocketClass } from "./sync-socket.ts"

/** The facts about one open project of a server. */
export interface SyncState {
  /**
   * - `connecting`: an attempt runs or the next one is due soon.
   * - `offline`: the browser itself says that it has no network.
   */
  connection: "connected" | "connecting" | "offline"
  name: string
  /** As the server last said. It decides what the window offers. */
  role: Role
  /** The person cannot change anything now. */
  isReadOnly: boolean
  /**
   * Some text or file is here that the server has not confirmed. It can lag
   * behind for files, so ask `checkUnsent` before deleting anything.
   */
  hasUnsent: boolean
  /** Some of that is on its way or will be: it is not refused or stuck. */
  isSending: boolean
  /**
   * Some edits build on others that neither this device nor the server has, so
   * they cannot be added or sent. Only the person can do something about it.
   */
  isStuck: boolean
  /** Nothing is sent or received any more, and why. */
  end: LinkEnd | null
  /** The offline copy was deleted. What the window shows has no use now. */
  isDeleted: boolean
}

export interface ServerSync extends Store<SyncState> {
  readonly files: ServerFiles
  /** What the windows of all people share, such as carets. Not stored. */
  readonly awareness: NonNullable<HocuspocusProvider["awareness"]>
  /** Whether something here may be unsent, files included. */
  checkUnsent(): Promise<boolean>
  /** Unsent edits that are not in the document, stuck or not yet. */
  getWaiting(): Uint8Array | null
  /** Deletes what is stuck from this device. Says whether it is gone. */
  dropStuck(): Promise<boolean>
  /** Tries now, also after an end. */
  retry(): void
  /** Asks the server for the name and the role, such as after a change. */
  refresh(): Promise<void>
  /** Deletes the offline copy, with whatever is unsent in it. */
  discard(): Promise<void>
}

export interface ServerDocument extends DocumentSession {
  /** The offline copies, with files that come from the server if needed. */
  readonly storage: ProjectStorage
  readonly sync: ServerSync
  /** Beside the copy, so that signing out deletes it too. */
  readonly memory: ProjectMemoryPlace
}

export type ServerDocumentProblem =
  | OpenDocumentProblem
  /** It was never open here, and there is no connection now. */
  | { type: "needs-connection" }
  /** It has no content yet. Someone who may edit has to give it the first. */
  | { type: "empty"; project: Project }
  | { type: "no-access" }
  | { type: "signed-out" }

/** What a project on a server needs, besides its ID. */
export interface ServerHome {
  client: Client
  /** In place of the browser's own. */
  socket?: SocketClass
  copies: OfflineCopies
  /** Such as `https://unitex.example`. */
  origin: string
  /** Finds out whether this account is still signed in. */
  admit: () => Promise<Admission>
  /** What is open in this window. The offline copy can lack its last edits. */
  readonly open: Map<ProjectId, ServerDocument>
}

/** Writing down what the server has confirmed takes a while in long texts. */
const BETWEEN_CONFIRMS = 2000

/**
 * Opens a project of a server from its offline copy, and keeps it in sync. If
 * there is no copy yet, this waits for the server.
 *
 * Every window has a connection of its own. The server ties a caret to its
 * connection, and a window that depends on another one stops when the browser
 * puts that one to sleep. Windows also send each other their edits, so they
 * stay the same without a connection, and what one could not send another does.
 */
export async function openServerDocument(
  home: ServerHome,
  id: ProjectId,
  /** Whether someone works in it, or it only sends what is unsent. */
  { isShown = true } = {}
): Promise<
  | { ok: true; session: ServerDocument }
  | { ok: false; problem: ServerDocumentProblem }
> {
  const { client, copies } = home
  const { infos, documents, projects } = copies.storage
  const store = createStore<SyncState>({
    connection: navigator.onLine ? "connecting" : "offline",
    name: "",
    role: "viewer",
    isReadOnly: true,
    hasUnsent: false,
    isSending: false,
    isStuck: false,
    end: null,
    isDeleted: false,
  })
  const set = (changes: Partial<SyncState>) => {
    const before = store.getState()
    const isNew = Object.entries(changes).some(
      ([key, value]) => before[key as keyof SyncState] !== value
    )
    if (isNew) store.set(changes)
  }

  /** What the server says about editing. Null before it does. */
  let mayWrite: boolean | null = null
  /** The edits from here that the server has not acknowledged yet. */
  let unsent: Uint8Array[] = []
  /** This connection has brought all that the server has. */
  let hasSynced = false
  /** `files` and `link` are there, too. */
  let isReady = false
  let isGone = false
  /** Access ended, and the copy stays for what is unsent in it. */
  let isLeft = false
  /** Null while this opens. */
  let stopKeeping: (() => void) | null = null
  let confirmTimer: ReturnType<typeof setTimeout> | undefined
  let confirmedAt = 0
  let confirming = Promise.resolve(true)

  const isReadOnly = () =>
    mayWrite === null ? !can(store.getState().role, "edit") : !mayWrite
  /** What is typed now would never reach anyone. */
  const isEnded = () => {
    const { end } = store.getState()
    return end === "no-access" || end === "project-deleted"
  }
  /** Edits from the server carry this until there is a provider. */
  const origin = {}
  const keepOptions = {
    scope: copies.name,
    server: origin as object,
    isReadOnly,
    onEdit(update: Uint8Array) {
      // Another window can pass on what the server sent, in another order.
      if (hasUpdate(confirmed, update)) return
      unsent.push(update)
      show()
    },
    onWaiting: () => show(),
    onServerEdit(update: Uint8Array) {
      addUpdate(confirmed, update)
      confirmSoon()
    },
    beforeStoring: () => writeConfirmed(),
    isSafe: () => !store.getState().hasUnsent,
    onDeleted() {
      isGone = true
      stopKeeping?.()
    },
  }

  const [info, record] = await Promise.all([
    infos.get(id),
    projects.get(id),
  ]).catch((error: unknown) => {
    console.warn("The offline copies could not be read:", error)
    return [null, null]
  })
  const confirmed = info?.confirmed ?? nothingConfirmed()
  if (info) set({ role: info.role, isReadOnly: !can(info.role, "edit") })
  if (record) set({ name: record.name })
  // Until the server says something else.
  if (info?.isLost) set({ end: "no-access" })

  let result = await keepDocument(copies.storage, id, keepOptions)
  if (!result.ok && result.problem.type === "damaged") {
    // The server has it whole.
    await documents.delete(id)
    result = await keepDocument(copies.storage, id, keepOptions)
  }
  if (!result.ok) return result
  const { kept } = result
  const { doc } = kept
  /** For what is in the document, and was never noticed as an edit. */
  const findUnsent = () => {
    if (!isConfirmed(doc, confirmed)) unsent.push(Y.encodeStateAsUpdate(doc))
  }
  findUnsent()

  /** Files the server has, until there is a place to write that down. */
  let early = info ? null : new Set<ContentHash>()
  const files = createServerFiles({
    client,
    scope: copies.name,
    project: id,
    local: copies.storage.blobs,
    onServer: info?.filesOnServer ?? [],
    onAnswer: (filesOnServer, filesNotOnServer) => {
      if (isGone) return
      infos.change(id, { filesOnServer, filesNotOnServer }).catch(console.warn)
      if (!early) return
      for (const hash of filesNotOnServer) early.delete(hash)
      for (const hash of filesOnServer) early.add(hash)
      confirmSoon()
    },
    isAdmitted: async () => (await home.admit()) === "ok",
  })

  const getWaiting = () => {
    const waiting = kept.getWaiting()
    return waiting && !hasUpdate(confirmed, waiting) ? waiting : null
  }
  const hasUnsentText = () => unsent.length > 0 || getWaiting() !== null
  function show() {
    if (isGone || !isReady) return
    const { unsent: hashes, uploadProblems } = files.getState()
    const isWaiting = getWaiting() !== null
    // The server can have what is missing, so it has to say all first.
    const isStuck = isWaiting && hasSynced && kept.isStuck()
    set({
      isReadOnly: isReadOnly() || isEnded(),
      hasUnsent: hasUnsentText() || hashes.length > 0 || isLeft,
      isSending:
        unsent.length > 0 ||
        (isWaiting && !isStuck) ||
        hashes.length > uploadProblems.length,
      isStuck,
    })
  }

  const checkUnsent = async () =>
    // Someone can type while the files are looked for.
    hasUnsentText() || (await files.hasUnsent()) || hasUnsentText()

  /**
   * Writes down what the server has. It is not needed at once. False while
   * nothing on this device says that there is such a project.
   */
  function writeConfirmed(): Promise<boolean> {
    if (confirmTimer === undefined || isGone) return confirming
    clearTimeout(confirmTimer)
    confirmTimer = undefined
    confirmedAt = Date.now()
    return (confirming = putConfirmed())
  }
  async function putConfirmed() {
    try {
      if (!(await infos.change(id, { confirmed }))) {
        confirmSoon()
        return false
      }
      if (early) {
        const filesOnServer = [...early]
        early = null
        await infos.change(id, { filesOnServer })
      }
      return true
    } catch (error) {
      console.warn("What the server has could not be written down:", error)
      confirmSoon()
      // Storing the text says why nothing can be stored.
      return true
    }
  }
  function confirmSoon() {
    if (isGone) return
    const wait = confirmedAt + BETWEEN_CONFIRMS - Date.now()
    confirmTimer ??= setTimeout(() => void writeConfirmed(), Math.max(0, wait))
  }

  async function refresh(): Promise<void> {
    const project = await client.getProject({ params: { project: id } })
    if (isGone) return
    set({ name: project.name, role: project.role })
    show()
    await copies.remember(project).catch(console.warn)
  }
  const refreshQuietly = () =>
    refresh().catch((error: unknown) =>
      console.warn("The project's role could not be loaded:", error)
    )

  function end() {
    isGone = true
    unsent = []
    clearTimeout(confirmTimer)
    files.stop()
    link.stop()
    set({
      hasUnsent: false,
      isSending: false,
      isStuck: false,
      isReadOnly: true,
      isDeleted: true,
    })
    settle({ type: "needs-connection" })
  }
  async function discard(): Promise<void> {
    isGone = true
    // What others still send is not to be answered.
    link.stop()
    const { end } = store.getState()
    const isBack = end !== "no-access" && end !== "project-deleted"
    await kept.deleteStored(() => copies.remove(id, { isBack }))
  }

  /** What opening waits for: the first content, or why there is none. */
  let settle: (problem: ServerDocumentProblem | null) => void
  const settled = new Promise<ServerDocumentProblem | null>(
    (resolve) => (settle = resolve)
  )

  const link = createLink({
    url: home.origin.replace(/^http/, "ws") + syncPath(id),
    socket: home.socket,
    doc,
    admit: home.admit,
    onScope(next) {
      const before = isReadOnly()
      mayWrite = next
      if (before && next) {
        // The editor's repairs were for this window only. What is typed from
        // now on can build on them.
        kept.share()
        findUnsent()
      }
      files.setMayWrite(next)
      show()
      void refreshQuietly()
    },
    onSynced() {
      hasSynced = true
      settle(null)
      // What waited for this is added first.
      queueMicrotask(show)
    },
    onAllStored() {
      if (unsent.length === 0) return
      for (const update of unsent) addUpdate(confirmed, update)
      unsent = []
      show()
      confirmSoon()
    },
    onStatus(isConnected) {
      isLeft = false
      hasSynced = false
      files.setConnected(isConnected)
      set({ connection: connectionNow(isConnected), end: null })
      show()
    },
    onFailed() {
      set({ connection: connectionNow(false) })
      settle({ type: "needs-connection" })
    },
    onEnd(why) {
      const isLost = why === "no-access" || why === "project-deleted"
      set({ end: why, connection: connectionNow(false) })
      settle(
        isLost
          ? { type: "no-access" }
          : why === "signed-out"
            ? { type: why }
            : { type: "needs-connection" }
      )
      if (!isLost) return
      show()
      // Nobody can send it any more, so it is kept only to be downloaded.
      checkUnsent()
        .then(async (hasUnsent) => {
          if (!hasUnsent) return discard()
          isLeft = true
          show()
          await infos.change(id, { isLost: true })
        })
        .catch(console.warn)
    },
  })
  keepOptions.server = link.provider
  stopKeeping = end
  link.provider.on("stateless", ({ payload }: { payload: string }) => {
    if (payload === PROJECT_CHANGED) void refreshQuietly()
  })
  const connectionNow = (isConnected: boolean) =>
    isConnected ? "connected" : navigator.onLine ? "connecting" : "offline"
  const onNetwork = () => {
    const { connection } = store.getState()
    set({ connection: connectionNow(connection === "connected") })
  }
  addEventListener("offline", onNetwork)
  addEventListener("online", onNetwork)

  const onLeave = () => void writeConfirmed()
  addEventListener("pagehide", onLeave)
  document.addEventListener("visibilitychange", onLeave)
  const stopShowing = files.subscribe(show)
  isReady = true

  async function close() {
    removeEventListener("offline", onNetwork)
    removeEventListener("online", onNetwork)
    removeEventListener("pagehide", onLeave)
    document.removeEventListener("visibilitychange", onLeave)
    link.stop()
    await writeConfirmed()
    files.stop()
    stopShowing()
    isGone = true
    await kept.close()
  }
  const fail = async (problem: ServerDocumentProblem) => {
    await close()
    return { ok: false, problem } as const
  }

  // What the server has can only be written down of a project that is known
  // here. Otherwise all of its text would seem to be unsent later.
  if (!info && !isGone) {
    await within(PATIENCE_MS, refresh()).catch((error: unknown) =>
      console.warn("The project's role could not be loaded:", error)
    )
  }
  if (isGone) end()
  else link.start()
  let opened = openProject(doc)
  if (!opened.ok && opened.problem.type === "no-meta") {
    const problem = await settled
    if (problem) return fail(problem)
    opened = openProject(doc)
  }
  if (!opened.ok) {
    if (opened.problem.type !== "no-meta") return fail(opened.problem)
    try {
      const project = await client.getProject({ params: { project: id } })
      return await fail({ type: "empty", project })
    } catch (error) {
      console.warn("The project's role could not be loaded:", error)
      return fail({
        type:
          error instanceof ApiError && error.code === "not-found"
            ? "no-access"
            : "needs-connection",
      })
    }
  }
  const { project } = opened
  files.follow(project)
  show()

  const { getSaveProblem, subscribe } = kept
  const session: ServerDocument = {
    project,
    getSaveProblem,
    subscribe,
    async save() {
      const isStored = await kept.save()
      await writeConfirmed()
      return isStored
    },
    storage: { ...copies.storage, blobs: files.blobs satisfies BlobStore },
    memory: {
      stored: info?.window,
      write(window) {
        // After signing out, there is no place to write it to.
        infos.change(id, { window }).catch(() => {})
      },
    },
    sync: {
      getState: store.getState,
      subscribe: store.subscribe,
      files,
      awareness: link.provider.awareness!,
      checkUnsent,
      getWaiting,
      dropStuck: () => kept.dropStuck(),
      retry() {
        link.retry()
        files.retry()
      },
      refresh,
      discard,
    },
    async close() {
      project.close()
      await close()
      // Only now, because until then its last edits may be nowhere else.
      if (home.open.get(id) === session) home.open.delete(id)
      store.set({})
    },
  }
  if (isShown) home.open.set(id, session)
  return { ok: true, session }
}

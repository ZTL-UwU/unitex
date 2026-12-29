import { storageProblemOf } from "@unitex/app-ui"
import {
  openProject,
  type OpenProblem,
  type Project,
  type ProjectId,
} from "@unitex/project-model"
import * as Y from "yjs"

import type { BrowserStorage } from "./indexeddb.ts"
import { holdOpen } from "./project-lock.ts"
import {
  addUpdate,
  hasPartOf,
  hasUpdate,
  nothingConfirmed,
  without,
} from "./server/confirmed.ts"
import { takePending } from "./server/left-over.ts"

/**
 * Why edits are not stored. `full`: there is no space left. `too-large`: they
 * are more than the storage takes at once.
 */
export type SaveProblem = "full" | "failed" | "too-large"

export type OpenDocumentProblem =
  /** No project with this ID here. */
  | { type: "not-found" }
  /** The storage could not be read. */
  | { type: "storage"; error: unknown }
  | OpenProblem

export interface DocumentSession {
  readonly project: Project
  /** Null while edits get stored. It stays until one does again. */
  getSaveProblem(): SaveProblem | null
  subscribe(listener: () => void): () => void
  /**
   * Stores what is not stored yet, now. Says whether everything is, which it
   * never is once the stored document is being deleted.
   */
  save(): Promise<boolean>
  /** Stores what is left, and ends the session. */
  close(): Promise<void>
}

/** How long typing collects before it is stored. */
const SAVE_DELAY = 200
const RETRY_DELAY = 3000
/** This many stored updates become one. */
const MANY_UPDATES = 200
/** The list of projects need not know the time of the last edit exactly. */
const TOUCH_INTERVAL = 60_000
/** Before looking for what is missing, which mostly is on its way. */
const FIRST_SEARCH_MS = 500
const MAX_SEARCH_MS = 60_000
/** After as many in vain, which take half a minute, nobody has it. */
const MANY_SEARCHES = 5
/** Another window can change the stored document in between. */
const MANY_DROPS = 5

type Message =
  | {
      type: "update"
      update: Uint8Array
      /** So whoever gets it need not send it to the server. */
      isFromServer: boolean
    }
  /** Asks for what the sender, who has `vector`, does not have. */
  | { type: "hello"; vector: Uint8Array; isAnswer: boolean }
  /** The stored document is being deleted, with edits that nobody may keep. */
  | { type: "deleting" }
  | { type: "deleted" }
  /** The person gave up on these edits, which nobody could add. */
  | { type: "dropped"; update: Uint8Array }
  /**
   * The sender ends and has stored what it could. A window that is just opening
   * can have read the storage before that, and got no answer to its `hello`.
   */
  | { type: "closed" }

/** A document that is stored here while it is open, whatever is in it. */
export interface KeptDocument extends Omit<DocumentSession, "project"> {
  readonly doc: Y.Doc
  /** Stores what the document has now, and gives it to the other windows. */
  share(): void
  /** Edits that build on something that is not here. Nobody sees them. */
  getWaiting(): Uint8Array | null
  /** Neither the other windows nor the storage have what those build on. */
  isStuck(): boolean
  /**
   * Deletes the edits that are stuck, for all windows. Says whether they are
   * gone. If not, all is as before.
   */
  dropStuck(): Promise<boolean>
  /** Runs `work`, which deletes the stored document. No window stores then. */
  deleteStored(work: () => Promise<void>): Promise<void>
}

/** How a copy of a document on a server differs from one that is only here. */
export interface KeepOptions {
  /** Windows share edits only with those of the same account. */
  scope: string
  /** What brings edits from the server uses it as their origin. */
  server: object
  /**
   * The person may only read. The editor still repairs what it opens, and that
   * is for this window only, because the server never takes it.
   */
  isReadOnly(): boolean
  /** Something was edited here, or in another window, that may be unsent. */
  onEdit(update: Uint8Array): void
  /** `getWaiting` or `isStuck` changed. */
  onWaiting(): void
  /**
   * This came from the server, here or in another window. It can still wait for
   * something else here.
   */
  onServerEdit(update: Uint8Array): void
  /**
   * Writes down that the server has what came from there. Before that is stored,
   * because the page can end in between, and then it would seem to be unsent.
   * False if there is no place for that yet, so that it has to wait.
   */
  beforeStoring(): Promise<boolean>
  /** The stored document was deleted, here or in another window. */
  onDeleted(): void
  /** Nothing is lost if it cannot be stored here. */
  isSafe(): boolean
}

type Kept =
  { ok: true; kept: KeptDocument } | { ok: false; problem: OpenDocumentProblem }

/**
 * Opens a stored project, stores every edit, and keeps all windows that have it
 * open the same.
 */
export async function openDocument(
  storage: BrowserStorage,
  id: ProjectId
): Promise<
  | { ok: true; session: DocumentSession }
  | { ok: false; problem: OpenDocumentProblem }
> {
  const result = await keepDocument(storage, id)
  if (!result.ok) return result
  const { kept } = result
  const opened = openProject(kept.doc)
  if (!opened.ok) {
    await kept.close()
    return opened
  }
  const { project } = opened
  const { getSaveProblem, subscribe, save } = kept
  return {
    ok: true,
    session: {
      project,
      getSaveProblem,
      subscribe,
      save,
      async close() {
        await save()
        project.close()
        await kept.close()
      },
    },
  }
}

/**
 * Each window stores what it gets from the others too. Otherwise its own edits
 * could be stored without the ones they build on, if the other window is closed
 * at the wrong moment, and Yjs would leave them out for ever. Yjs ignores what
 * is there twice.
 */
export async function keepDocument(
  storage: BrowserStorage,
  id: ProjectId,
  copy?: KeepOptions
): Promise<Kept> {
  const { projects, documents } = storage
  // That of a project on a server is there.
  const keepOld = copy ? "nothing" : "history"
  const release = await holdOpen(id, copy?.scope)
  const doc = new Y.Doc()
  const channel = new BroadcastChannel(
    `unitex-project-${copy ? `${copy.scope}-` : ""}${id}`
  )

  const listeners = new Set<() => void>()
  let saveProblem: SaveProblem | null = null
  let unsaved: Uint8Array[] = []
  /** Some of `unsaved` may be nowhere else. The rest the server has. */
  let hasOwn = false
  let saving: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let storedUpdates = 0
  let touchedAt = 0
  let isForgotten = false
  let isStopped = false
  /** True while an edit from another window is applied. */
  let isRelaying = false

  /**
   * What builds on edits that are not here yet, as one update or none. Yjs
   * would keep it and add it together with whatever brings those edits. If the
   * server does, it would seem to come from there, and would never be sent.
   */
  let waiting: Uint8Array | null = null
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let searchDelay = FIRST_SEARCH_MS
  /** What all of the last searches were for, and how many those are. */
  let sought: Uint8Array | null = null
  let searches = 0
  /** The last one read the storage. Otherwise, what is missing can be there. */
  let hasLooked = false

  const send = (message: Message) => channel.postMessage(message)
  const hello = (isAnswer = false) =>
    send({ type: "hello", vector: Y.encodeStateVector(doc), isAnswer })

  // From before the load, so that no edit falls between the two.
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "update") {
      if (isForgotten) return
      // First, so that what has to wait here never counts as unsent.
      if (data.isFromServer) copy?.onServerEdit(data.update)
      const rest = add(
        data.update,
        data.isFromServer && copy ? copy.server : channel
      )
      if (!rest) return
      // The window that it comes from may be gone before it is complete.
      return keep(rest, data.isFromServer)
    }
    if (data.type === "deleting") return forget()
    if (data.type === "deleted") return copy?.onDeleted()
    if (data.type === "dropped") return void drop(data.update)
    if (data.type === "closed") return void quietly(addStored)
    if (data.type !== "hello") return
    // It has repairs that are not for others, and nothing else of its own.
    if (isForgotten || copy?.isReadOnly()) return
    send({
      type: "update",
      update: Y.encodeStateAsUpdate(doc, data.vector),
      isFromServer: false,
    })
    if (!data.isAnswer) hello(true)
  }

  /** Adds what comes from other windows. Returns what has to wait. */
  function add(update: Uint8Array, origin: object): Uint8Array | null {
    isRelaying = true
    try {
      Y.applyUpdate(doc, update, origin)
    } finally {
      isRelaying = false
    }
    return holdBack()
  }

  /** Takes out of Yjs what it could not add yet. */
  function holdBack(): Uint8Array | null {
    const rest = takePending(doc)
    if (!rest) return null
    setWaiting(waiting ? Y.mergeUpdates([waiting, rest]) : rest)
    searchTimer ??= setTimeout(() => void search(), searchDelay)
    return rest
  }

  function setWaiting(next: Uint8Array | null) {
    const isNew = !next !== !waiting
    waiting = next
    if (!waiting) stopSearching()
    if (isNew) copy?.onWaiting()
  }

  /** So that the next edit that waits is looked for at once. */
  function stopSearching() {
    clearTimeout(searchTimer)
    searchTimer = undefined
    searchDelay = FIRST_SEARCH_MS
    sought = null
  }

  /** Always as edits of a window, so they count as unsent. */
  function addWaiting() {
    if (!waiting || isForgotten || isStopped) return
    const update = waiting
    waiting = null
    add(update, channel)
    // Now that it is clear whether anything still waits.
    if (waiting) return
    stopSearching()
    copy?.onWaiting()
  }
  // Not at once, because the editor may be in the middle of a change.
  const onChanged = () => waiting && queueMicrotask(addWaiting)

  /** The other window has what is missing, or it has stored it and is gone. */
  async function search() {
    searchTimer = undefined
    if (!waiting) return
    // Only now, because the windows had to have time for an answer.
    if (hasLooked) searches++
    hasLooked = false
    // What came since may only be late, so that is a new search.
    if (!sought || !isAllOf(sought, waiting)) {
      sought = waiting
      searches = 0
      searchDelay = FIRST_SEARCH_MS
    }
    if (isStuck()) copy?.onWaiting()
    hello()
    searchDelay = Math.min(2 * searchDelay, MAX_SEARCH_MS)
    searchTimer = setTimeout(() => void search(), searchDelay)
    await quietly(async () => {
      await addStored()
      hasLooked = true
    })
  }

  /** Always as edits of a window, so what the server lacks counts as unsent. */
  async function addStored() {
    const { updates } = await documents.load(id)
    if (isForgotten || isStopped || updates.length === 0) return
    add(Y.mergeUpdates(updates), channel)
  }

  const isStuck = () =>
    searches >= MANY_SEARCHES &&
    sought !== null &&
    waiting !== null &&
    isAllOf(sought, waiting)

  /** Deletes edits that wait, and nothing else. Says whether they are gone. */
  async function drop(dropped: Uint8Array): Promise<boolean> {
    // What is just being stored can have them.
    while (saving) await saving
    // They are no longer stuck, so they stay.
    if (isForgotten || isStopped || hasPartOf(doc, dropped)) return false
    const before = unsaved
    unsaved = unsaved.flatMap((update) => without(update, dropped) ?? [])
    const wasUnsaved =
      unsaved.length < before.length ||
      unsaved.some((update, i) => update !== before[i])
    const isGone = await dropStored(dropped).catch((error: unknown) => {
      console.warn("Edits could not be deleted:", error)
      return false
    })
    if (isForgotten || isStopped) return false
    if (!isGone || hasPartOf(doc, dropped)) {
      if (wasUnsaved || isGone) {
        keep(dropped)
      }
      return false
    }
    if (waiting) setWaiting(without(waiting, dropped))
    return true
  }

  async function dropStored(dropped: Uint8Array): Promise<boolean> {
    // Looks again each time, because `compact` does not say if it did nothing.
    for (let i = 0; i < MANY_DROPS; i++) {
      const { updates, cursor } = await documents.load(id)
      const stored = new Y.Doc()
      for (const update of updates) Y.applyUpdate(stored, update)
      const pending = takePending(stored)
      const state = Y.encodeStateAsUpdate(stored)
      const isAdded = hasPartOf(stored, dropped)
      stored.destroy()
      // Another window had what was missing.
      if (isAdded) return false
      const rest = pending && without(pending, dropped)
      if (rest === pending) return true
      if (isForgotten) return false
      const next = rest ? Y.mergeUpdates([state, rest]) : state
      await documents.compact(id, cursor, next, keepOld)
    }
    return false
  }

  function setSaveProblem(problem: SaveProblem | null) {
    if (problem === saveProblem) return
    saveProblem = problem
    for (const listener of [...listeners]) listener()
  }

  function forget() {
    isForgotten = true
    unsaved = []
    waiting = null
    setSaveProblem(null)
  }

  function keep(update: Uint8Array, isFromServer = false) {
    unsaved.push(update)
    if (!isFromServer) hasOwn = true
    saveSoon()
  }

  const saveSoon = (delay = SAVE_DELAY) => {
    timer ??= setTimeout(() => void save(), delay)
  }

  function save(): Promise<void> {
    clearTimeout(timer)
    timer = undefined
    saving ??= saveAll().finally(() => (saving = null))
    return saving
  }

  async function saveAll() {
    while (unsaved.length > 0) {
      const { length } = unsaved
      const isNoted = hasOwn || !copy || (await copy.beforeStoring())
      if (isForgotten) return
      if (!isNoted && !hasOwn) return saveSoon(RETRY_DELAY)
      const update = Y.mergeUpdates(unsaved.slice(0, length))
      unsaved = [update, ...unsaved.slice(length)]
      try {
        await documents.append(id, update)
      } catch (error) {
        if (isForgotten) return
        console.warn("Edits could not be stored:", error)
        setSaveProblem(saveProblemOf(error))
        return saveSoon(RETRY_DELAY)
      }
      unsaved = unsaved.slice(1)
      if (unsaved.length === 0) hasOwn = false
      setSaveProblem(null)
      if (++storedUpdates >= MANY_UPDATES) await quietly(compact)
      if (Date.now() - touchedAt > TOUCH_INTERVAL) await quietly(touch)
    }
  }

  async function compact() {
    storedUpdates = 0
    const { updates, cursor } = await documents.load(id)
    // Not from `doc`, which can have what is not meant to be stored.
    const stored = new Y.Doc()
    for (const update of updates) Y.applyUpdate(stored, update)
    if (isForgotten) return
    await documents.compact(id, cursor, Y.encodeStateAsUpdate(stored), keepOld)
    stored.destroy()
  }

  async function touch() {
    touchedAt = Date.now()
    const record = await projects.get(id)
    if (record) await projects.put({ ...record, updatedAt: touchedAt })
  }

  /** `documents` is the origin of what is stored already. */
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === documents || isForgotten) return
    const isFromServer = copy !== undefined && origin === copy.server
    // The editor can repair it at once, and that is an edit of this window.
    const isRelayed = isRelaying && (isFromServer || origin === channel)
    // Yjs puts half of such a repair into this update as well: what it adds,
    // and not what it deletes. All of it comes in the next one.
    if (isFromServer || isRelayed) update = withoutClient(update, doc)
    if (!isFromServer && !isRelayed && copy?.isReadOnly()) return
    if (!isRelayed) send({ type: "update", update, isFromServer })
    if (isFromServer) copy.onServerEdit(update)
    else copy?.onEdit(update)
    keep(update, isFromServer)
  }
  /** The page may end before it can wait for what is being stored. */
  const onLeave = () => {
    if (saving && unsaved.length > 0 && hasOwn) {
      void quietly(() => documents.append(id, Y.mergeUpdates(unsaved)))
    }
    void save()
  }
  function sayClosed() {
    if (isForgotten) return
    // It is still being stored, or cannot be.
    if (unsaved.length > 0) {
      const update = Y.mergeUpdates(unsaved)
      send({ type: "update", update, isFromServer: false })
    }
    send({ type: "closed" })
  }
  const onPageHide = () => {
    onLeave()
    sayClosed()
  }
  const onHidden = () => {
    if (document.visibilityState === "hidden") onLeave()
  }
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    onLeave()
    if (saveProblem && !copy?.isSafe()) event.preventDefault()
  }
  // Messages do not reach a page that the browser keeps for the Back button.
  const onShow = ({ persisted }: PageTransitionEvent) => persisted && hello()

  // Not only when the next edit fails to be stored.
  const stopLooking = storage.onLost?.(() => {
    if (!isForgotten) setSaveProblem("failed")
  })

  function stop() {
    isStopped = true
    clearTimeout(timer)
    clearTimeout(searchTimer)
    stopLooking?.()
    doc.off("update", onUpdate)
    doc.off("afterAllTransactions", onChanged)
    removeEventListener("pagehide", onPageHide)
    removeEventListener("pageshow", onShow)
    removeEventListener("beforeunload", onBeforeUnload)
    document.removeEventListener("visibilitychange", onHidden)
    channel.close()
    doc.destroy()
    release()
  }

  doc.on("update", onUpdate)
  doc.on("afterAllTransactions", onChanged)
  try {
    const [record, stored] = await Promise.all([
      projects.get(id),
      documents.load(id),
    ])
    if (!record && !copy) {
      stop()
      return { ok: false, problem: { type: "not-found" } }
    }
    try {
      doc.transact(() => {
        for (const update of stored.updates) Y.applyUpdate(doc, update)
      }, documents)
      holdBack()
    } catch {
      stop()
      return { ok: false, problem: { type: "damaged" } }
    }
    storedUpdates = stored.updates.length
  } catch (error) {
    // The server has it as well.
    if (!copy) {
      stop()
      return { ok: false, problem: { type: "storage", error } }
    }
    console.warn("The offline copy could not be read:", error)
    saveProblem = "failed"
  }

  addEventListener("pagehide", onPageHide)
  addEventListener("pageshow", onShow)
  addEventListener("beforeunload", onBeforeUnload)
  document.addEventListener("visibilitychange", onHidden)
  hello()

  const kept: KeptDocument = {
    doc,
    getSaveProblem: () => saveProblem,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async save() {
      await save()
      return unsaved.length === 0 && !isForgotten
    },
    share() {
      if (isForgotten) return
      const update = Y.encodeStateAsUpdate(doc)
      send({ type: "update", update, isFromServer: false })
      keep(update)
    },
    getWaiting: () => waiting,
    isStuck,
    async dropStuck() {
      const dropped = waiting
      if (!dropped || !isStuck() || !(await drop(dropped))) return false
      // Each deletes it again, because it may just have stored it.
      send({ type: "dropped", update: dropped })
      return true
    },
    async deleteStored(work) {
      forget()
      send({ type: "deleting" })
      await work()
      send({ type: "deleted" })
      copy?.onDeleted()
    },
    async close() {
      await save()
      sayClosed()
      stop()
    },
  }
  return { ok: true, kept }
}

function saveProblemOf(error: unknown): SaveProblem {
  const problem = storageProblemOf(error)
  if (problem === "limit") return "too-large"
  return problem === "full" ? "full" : "failed"
}

/** Without what this window has added itself. */
function withoutClient(update: Uint8Array, { store, clientID }: Y.Doc) {
  const own = Y.getState(store, clientID)
  if (own === 0) return update
  return Y.diffUpdate(update, Y.encodeStateVector(new Map([[clientID, own]])))
}

/** Whether `update` has nothing that is not in `all`. */
function isAllOf(all: Uint8Array, update: Uint8Array): boolean {
  const known = nothingConfirmed()
  addUpdate(known, all)
  return hasUpdate(known, update)
}

/** For work that the next attempt makes up for. */
async function quietly(work: () => Promise<void>) {
  try {
    await work()
  } catch (error) {
    console.warn(error)
  }
}

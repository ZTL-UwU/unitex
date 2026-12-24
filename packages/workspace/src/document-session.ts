import {
  openProject,
  type OpenProblem,
  type Project,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import * as Y from "yjs"

import { holdOpen } from "./project-lock.ts"

/** Why edits are not stored. `full`: there is no space left. */
export type SaveProblem = "full" | "failed"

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
  /** Stores what is not stored yet, now. Says whether everything is. */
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

type Message =
  | { type: "update"; update: Uint8Array }
  /** Asks for what the sender, who has `vector`, does not have. */
  | { type: "hello"; vector: Uint8Array; isAnswer: boolean }

/**
 * Opens a stored project, stores every edit, and keeps all windows that have it
 * open the same.
 *
 * Each window stores what it gets from the others too. Otherwise its own edits
 * could be stored without the ones they build on, if the other window is closed
 * at the wrong moment, and Yjs would leave them out for ever. Yjs ignores what
 * is there twice.
 */
export async function openDocument(
  storage: ProjectStorage,
  id: ProjectId
): Promise<
  | { ok: true; session: DocumentSession }
  | { ok: false; problem: OpenDocumentProblem }
> {
  const { projects, documents } = storage
  const release = await holdOpen(id)
  const doc = new Y.Doc()
  const channel = new BroadcastChannel(`unitex-project-${id}`)

  const listeners = new Set<() => void>()
  let saveProblem: SaveProblem | null = null
  let unsaved: Uint8Array[] = []
  let saving: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let storedUpdates = 0
  let touchedAt = 0

  const send = (message: Message) => channel.postMessage(message)
  const hello = (isAnswer = false) =>
    send({ type: "hello", vector: Y.encodeStateVector(doc), isAnswer })

  // From before the load, so that no edit falls between the two.
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "update") return Y.applyUpdate(doc, data.update, channel)
    send({ type: "update", update: Y.encodeStateAsUpdate(doc, data.vector) })
    if (!data.isAnswer) hello(true)
  }

  function setSaveProblem(problem: SaveProblem | null) {
    if (problem === saveProblem) return
    saveProblem = problem
    for (const listener of [...listeners]) listener()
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
      const update = Y.mergeUpdates(unsaved)
      unsaved = [update]
      try {
        await documents.append(id, update)
      } catch (error) {
        console.warn("Edits could not be stored:", error)
        setSaveProblem(isFull(error) ? "full" : "failed")
        return saveSoon(RETRY_DELAY)
      }
      unsaved = unsaved.slice(1)
      setSaveProblem(null)
      if (++storedUpdates >= MANY_UPDATES) await quietly(compact)
      if (Date.now() - touchedAt > TOUCH_INTERVAL) await quietly(touch)
    }
  }

  async function compact() {
    storedUpdates = 0
    const { updates, cursor } = await documents.load(id)
    // Another window may have stored something that has not got here yet.
    for (const update of updates) Y.applyUpdate(doc, update, documents)
    await documents.compact(id, cursor, Y.encodeStateAsUpdate(doc))
  }

  async function touch() {
    touchedAt = Date.now()
    const record = await projects.get(id)
    if (record) await projects.put({ ...record, updatedAt: touchedAt })
  }

  /** `documents` is the origin of what is stored already. */
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === documents) return
    if (origin !== channel) send({ type: "update", update })
    unsaved.push(update)
    saveSoon()
  }
  /** The page may end before it can wait for what is being stored. */
  const onLeave = () => {
    if (saving && unsaved.length > 0) {
      void quietly(() => documents.append(id, Y.mergeUpdates(unsaved)))
    }
    void save()
  }
  const onHidden = () => {
    if (document.visibilityState === "hidden") onLeave()
  }
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    onLeave()
    if (saveProblem) event.preventDefault()
  }
  // Messages do not reach a page that the browser keeps for the Back button.
  const onShow = ({ persisted }: PageTransitionEvent) => persisted && hello()

  function stop() {
    clearTimeout(timer)
    doc.off("update", onUpdate)
    removeEventListener("pagehide", onLeave)
    removeEventListener("pageshow", onShow)
    removeEventListener("beforeunload", onBeforeUnload)
    document.removeEventListener("visibilitychange", onHidden)
    channel.close()
    doc.destroy()
    release()
  }
  const fail = (problem: OpenDocumentProblem) => {
    stop()
    return { ok: false, problem } as const
  }

  doc.on("update", onUpdate)
  let project: Project
  try {
    const [record, stored] = await Promise.all([
      projects.get(id),
      documents.load(id),
    ])
    if (!record) return fail({ type: "not-found" })
    try {
      doc.transact(() => {
        for (const update of stored.updates) Y.applyUpdate(doc, update)
      }, documents)
    } catch {
      return fail({ type: "damaged" })
    }
    const opened = openProject(doc)
    if (!opened.ok) return fail(opened.problem)
    project = opened.project
    storedUpdates = stored.updates.length
  } catch (error) {
    return fail({ type: "storage", error })
  }

  addEventListener("pagehide", onLeave)
  addEventListener("pageshow", onShow)
  addEventListener("beforeunload", onBeforeUnload)
  document.addEventListener("visibilitychange", onHidden)
  hello()

  const session: DocumentSession = {
    project,
    getSaveProblem: () => saveProblem,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async save() {
      await save()
      return unsaved.length === 0
    },
    async close() {
      await save()
      project.close()
      stop()
    },
  }
  return { ok: true, session }
}

const isFull = (error: unknown) =>
  error instanceof DOMException && error.name === "QuotaExceededError"

/** For work that the next attempt makes up for. */
async function quietly(work: () => Promise<void>) {
  try {
    await work()
  } catch (error) {
    console.warn(error)
  }
}

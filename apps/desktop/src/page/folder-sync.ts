import {
  importFiles,
  type BinaryFile,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type FileChange,
  type FileContent,
  type ProjectFile,
  type ProjectPath,
} from "@unitex/project-model"
import {
  addFilesTo,
  createStore,
  type DocumentSession,
} from "@unitex/workspace"

import type {
  Conflict,
  Desktop,
  FolderProblem,
  FolderReply,
} from "../messages.ts"
import type { ProjectKey } from "../project-key.ts"

type Done = Required<Extract<FolderReply, { ok: true }>>
/**
 * Why the project did not take a version from the folder:
 *
 * - `not-text`: it would turn a text into a binary file.
 * - `changed`: it is not the version that the person decided about.
 * - `not-stored`: the project has it, but could lose it again.
 * - `read-only`: the person can only read the project.
 */
export type NotTaken =
  "not-text" | "too-large" | "changed" | "not-stored" | "read-only" | "failed"

export interface FolderState {
  /** Why nothing is written at all. */
  problem: FolderProblem | null
  /** Files that someone else changed. They stay as they are until `resolve`. */
  conflicts: Conflict[]
  failed: Done["failed"]
  skipped: Done["skipped"]
  /** What `resolve` could not do. */
  notTaken: { path: ProjectPath; reason: NotTaken }[]
}
export const nothingToSay: FolderState = {
  problem: null,
  conflicts: [],
  failed: [],
  skipped: [],
  notTaken: [],
}
export type FolderSync = ReturnType<typeof syncFolder>

/** What this needs of an open project. */
export interface FolderDocument extends Pick<
  DocumentSession,
  "project" | "save" | "getSaveProblem" | "subscribe"
> {
  /** Left out if the person can always change it. */
  isReadOnly?(): boolean
}

/** How long typing collects before it is written. */
const writeDelay = 500

/**
 * Keeps the folder that a person chose for a project like the project, for as
 * long as it is open. Does nothing while there is no such folder. Writes in one
 * direction: what others change in the folder comes into the project only
 * through `resolve`.
 *
 * The folder never gets what is stored nowhere else. Otherwise the project could
 * open again without it, and replace the newer text in the folder.
 */
export function syncFolder({
  id,
  document,
  blobs,
  ask,
}: {
  id: ProjectKey
  document: FolderDocument
  blobs: BlobStore
  ask: Desktop["folder"]
}) {
  const { project } = document
  const store = createStore(nothingToSay)
  const loaded = new Map<ContentHash, Bytes>()
  /** What the main process was given. Null before the first time. */
  let sent: Map<ProjectPath, FileContent> | null = null
  let isOpen = false
  /** Counts how often it was opened. Only the last time matters. */
  let openings = 0
  let isStopped = false
  /** There can be something that the folder does not have. */
  let isBehind = false
  /** The next write also tries what did not work before. */
  let isAgain = false
  /** It was just opened again because of a problem. */
  let isSecondTry = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function open(startOver = false): Promise<void> {
    // Until the answer is here, nothing knows which folder an edit would go to.
    isOpen = false
    const opening = ++openings
    const reply = await ask({ op: "open", project: id, startOver })
    if (isStopped || opening !== openings) return
    isOpen = reply.ok
    if (!reply.ok) {
      const { problem } = reply
      return store.set({
        ...nothingToSay,
        // There is no folder.
        problem: problem === "closed" ? null : problem,
      })
    }
    sent = null
    await write()
    // `write` only looks at files that the project changed since the last time.
    if (!isOpen || opening !== openings) return
    // It was opened just now, so opening it again would not help.
    isSecondTry = true
    await look()
  }

  const isMissing = (file: ProjectFile): file is BinaryFile =>
    file.kind === "binary" && !loaded.has(file.blob.hash)
  const canReadNow = () => !project.view.files.some(isMissing)

  async function loadBlobs() {
    const missing = project.view.files.filter(isMissing)
    for (const hash of new Set(missing.map(({ blob }) => blob.hash))) {
      const bytes = await blobs.get(hash).catch(() => null)
      if (bytes) loaded.set(hash, bytes)
    }
  }

  /** What the project has now. */
  function readNow() {
    const files = new Map<ProjectPath, FileContent>()
    const unavailable: ProjectPath[] = []
    for (const file of project.view.files) {
      const { path } = file
      if (file.kind === "text") {
        files.set(path, { kind: "text", text: project.textOf(file.id) ?? "" })
        continue
      }
      const { hash } = file.blob
      const bytes = loaded.get(hash)
      if (bytes) files.set(path, { kind: "binary", hash, bytes })
      else unavailable.push(path)
    }
    return { files, unavailable }
  }

  /** `again` also tries what did not work before. */
  async function write(again = false): Promise<void> {
    clearTimeout(timer)
    timer = undefined
    isBehind = true
    isAgain ||= again
    // When edits get stored again, this is called again.
    if (!isOpen || isStopped || !(await document.save())) return
    if (!canReadNow()) {
      await loadBlobs()
      // That can take a while, in which someone types or the copy is deleted.
      if (!(await document.save())) return
    }
    if (isOpen && !isStopped) await send()
  }

  /** Reads and sends at once: when the window closes, there is only now. */
  async function send(): Promise<void> {
    const { files, unavailable } = readNow()
    const before = sent
    const again = isAgain
    sent = files
    isBehind = isAgain = false
    const changes = before && changesBetween(before, files)
    if (changes?.length === 0 && !again) return
    await receive(
      await ask(
        changes
          ? { op: "apply", project: id, changes, unavailable }
          : {
              op: "write",
              project: id,
              files: Array.from(files, ([path, content]) => ({
                path,
                content,
              })),
              unavailable,
            }
      )
    )
  }

  function sendLast() {
    // What is being stored at this moment nearly always will be.
    if (!isBehind || !isOpen || isStopped || document.getSaveProblem()) return
    clearTimeout(timer)
    timer = undefined
    void send().catch(failed)
  }

  async function receive(reply: FolderReply): Promise<void> {
    if (isStopped) return
    if (reply.ok) {
      isSecondTry = false
      const { conflicts = [], failed = [], skipped } = reply
      return store.set({
        problem: null,
        conflicts,
        failed,
        ...(skipped && { skipped }),
      })
    }
    isOpen = false
    // Opening it again says more, or works.
    if (isSecondTry) return store.set({ problem: reply.problem })
    isSecondTry = true
    await open()
  }

  const failed = (error: unknown) => {
    console.error("The project's folder:", error)
    isOpen = false
    if (!isStopped) store.set({ problem: "disk" })
  }

  /** Looks for what others changed. */
  async function check(): Promise<void> {
    if (!isOpen) return open()
    await look()
    await write(true)
  }

  const look = async () => receive(await ask({ op: "check", project: id }))

  /** Returns why the project did not take the version of the folder. */
  async function resolveOne(
    { path, found, deleting }: Conflict,
    keep: "project" | "folder"
  ): Promise<NotTaken | null> {
    const settle = async (found: ContentHash | null) => {
      await ask({ op: "settle", project: id, path, found })
      return null
    }
    if (keep === "project") return settle(found)
    // Leaves the file to the person.
    if (deleting) return settle(null)
    if (document.isReadOnly?.()) return "read-only"
    const reply = await ask({ op: "read", project: id, path })
    if (isStopped) return null
    if (!reply.ok) return "failed"
    const { version = null, isTooLarge } = reply
    if (isTooLarge) return "too-large"
    // It changed again, so the person decided about something else.
    if ((version?.hash ?? null) !== found) return "changed"
    if (!version) {
      const file = project.fileAt(path)
      if (file) project.deleteFile(file.id)
      return null
    }
    const refusal = await whyNotTaken(path, version.bytes)
    if (refusal) return refusal
    const slash = path.lastIndexOf("/")
    const added = await addFilesTo(
      { project, blobs },
      path.slice(0, Math.max(0, slash)),
      [new File([version.bytes], path.slice(slash + 1))],
      () => Promise.resolve(true),
      // A project that is closed does not store it any more.
      () => isStopped
    )
    if (isStopped) return null
    if (!added.ok || added.ids.length !== 1) return "failed"
    // Before that, the only copy would be replaced.
    return (await document.save()) ? settle(found) : "not-stored"
  }

  async function whyNotTaken(
    path: ProjectPath,
    bytes: Bytes
  ): Promise<NotTaken | null> {
    const read = await importFiles([{ path, bytes }])
    if (!read.ok) return "too-large"
    if (read.skipped.length > 0) {
      return read.skipped[0]!.reason === "too-large" ? "too-large" : "failed"
    }
    const [kept] = read.keptAsBinary
    if (!kept || project.fileAt(path)?.kind !== "text") return null
    return kept.reason === "too-large" ? "too-large" : "not-text"
  }

  const writeSoon = () => {
    isBehind = true
    if (isOpen)
      timer ??= setTimeout(() => void write().catch(failed), writeDelay)
  }
  const stopFollowing = project.onChange(writeSoon)
  const stopWatching = document.subscribe(() => {
    if (isBehind && !document.getSaveProblem()) writeSoon()
  })
  void open().catch(failed)

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    check: () => check().catch(failed),
    /**
     * Also after another folder was chosen, or none. `startOver`: also if it is
     * not the folder that it was.
     */
    retry: (startOver = false) => open(startOver).catch(failed),
    /** What to keep of files that differ. The other version is lost. */
    async resolve(conflicts: readonly Conflict[], keep: "project" | "folder") {
      const paths = new Set(conflicts.map(({ path }) => path))
      const notTaken = store
        .getState()
        .notTaken.filter(({ path }) => !paths.has(path))
      try {
        for (const conflict of conflicts) {
          const reason = await resolveOne(conflict, keep)
          if (isStopped) return
          if (reason) notTaken.push({ path: conflict.path, reason })
        }
        store.set({ notTaken })
        await write(true)
      } catch (error) {
        failed(error)
      }
    },
    /** Writes what still waits. Works while the page closes. */
    flush: sendLast,
    stop() {
      sendLast()
      isStopped = true
      clearTimeout(timer)
      stopFollowing()
      stopWatching()
    },
  }
}

function changesBetween(
  before: ReadonlyMap<ProjectPath, FileContent>,
  after: ReadonlyMap<ProjectPath, FileContent>
): FileChange[] {
  const changes: FileChange[] = []
  for (const path of before.keys()) {
    if (!after.has(path)) changes.push({ type: "delete", path })
  }
  for (const [path, content] of after) {
    const old = before.get(path)
    if (!old || !isSame(old, content)) {
      changes.push({ type: "write", path, content })
    }
  }
  return changes
}

const isSame = (a: FileContent, b: FileContent) =>
  a.kind === "text"
    ? b.kind === "text" && a.text === b.text
    : b.kind === "binary" && a.hash === b.hash

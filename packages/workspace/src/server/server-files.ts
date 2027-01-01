import {
  hashContent,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type Project,
  type ProjectId,
} from "@unitex/project-model"
import { ApiError, type Client } from "@unitex/server-api"

import { whenUploadsAllow } from "../project-lock.ts"
import { createStore, type Store } from "../store.ts"

export interface UploadProblem {
  hash: ContentHash
  error: unknown
  /** The server does not want it. Any other error may have passed soon. */
  isFinal: boolean
}

export interface FilesState {
  /** Files that the server does not have yet, and that are here, so far. */
  unsent: readonly ContentHash[]
  /** Why the server did not take one of them. It is tried again. */
  uploadProblems: readonly UploadProblem[]
  /** Counts what arrived, so that whoever shows a file looks again. */
  arrived: number
  isConnected: boolean
  /** How many are on their way now. */
  downloading: number
}

export interface ServerFiles extends Store<FilesState> {
  /** Finds files here, or gets them from the server. */
  readonly blobs: BlobStore
  /**
   * Whether a file that `blobs` does not have can still come without anyone
   * asking again. The state changes when that ends.
   */
  mayCome(hash: ContentHash): boolean
  /** Keeps the files of this project the same here and on the server. */
  follow(project: Project): void
  setConnected(isConnected: boolean): void
  setMayWrite(mayWrite: boolean): void
  /**
   * Whether something here may be missing on the server. `unsent` can lag
   * behind, so ask this before anything is deleted or closed.
   */
  hasUnsent(): Promise<boolean>
  /** Tries again now what did not work. */
  retry(): void
  stop(): void
}

const UPLOADS_AT_ONCE = 2
const DOWNLOADS_AT_ONCE = 4
/** A build waits this long for files that are on their way, and no longer. */
const PATIENCE_MS = 3000
const FIRST_WAIT_MS = 2000
const MAX_WAIT_MS = 30_000
/** Whoever runs the server may have raised a limit meanwhile. */
const FINAL_WAIT_MS = 5 * 60_000

/** Something else than its hash says. */
class DamagedFile extends Error {}

/** Refused for what it is, so the same again only helps after a change. */
const isFinal = (error: unknown) =>
  error instanceof DamagedFile ||
  (error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 429].includes(error.status))

/**
 * The binary files of one project on a server. The document only has their
 * hashes. A file added here is uploaded as soon as there is a connection, and
 * one that others added is downloaded, so that the offline copy is complete.
 */
export function createServerFiles(options: {
  client: Client
  /** The account on this server, for `whenUploadsAllow`. */
  scope: string
  project: ProjectId
  /** Of the offline copies. */
  local: BlobStore
  /** What the server had when it last said so. */
  onServer: readonly ContentHash[]
  /** Whether the browser would still upload as the right person. */
  isAdmitted: () => Promise<boolean>
  /** What the server has and does not have, to remember for the next time. */
  onAnswer: (has: ContentHash[], lacks: ContentHash[]) => void
}): ServerFiles {
  const { client, local } = options
  const params = { project: options.project }
  const store = createStore<FilesState>({
    unsent: [],
    uploadProblems: [],
    arrived: 0,
    isConnected: false,
    downloading: 0,
  })

  let project: Project | null = null
  let stopFollowing = () => {}
  let isConnected = false
  let mayWrite = false
  let isStopped = false

  const onServer = new Set(options.onServer)
  /** What the server said since the connection began. */
  let isAsked = false
  /** What it did not have when asked for it, in this connection. */
  const absent = new Set<ContentHash>()
  /** What was too large to keep. */
  const held = new Map<ContentHash, Bytes>()
  const downloads = new Map<ContentHash, Promise<Bytes | null>>()
  let patientUntil = 0
  const uploads = new Set<ContentHash>()
  /** What went wrong last with a file, in either direction. */
  const failures = new Map<
    ContentHash,
    { error: unknown; count: number; retryAt: number }
  >()

  let wanted: ReadonlySet<ContentHash> = new Set()
  let isWorking = false
  let isStale = false
  let rounds = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const has = async (hash: ContentHash) =>
    held.has(hash) || (await local.has(hash).catch(() => false))

  async function read(hash: ContentHash): Promise<Bytes | null> {
    const kept = held.get(hash)
    if (kept) return kept
    // A damaged copy is as good as none, because the server has another.
    return local.get(hash).catch((error: unknown) => {
      console.warn("A file in the offline copy could not be read:", error)
      return null
    })
  }

  function download(hash: ContentHash) {
    const running = downloads.get(hash)
    if (running) return running
    if (downloads.size === 0) patientUntil = Date.now() + PATIENCE_MS
    const done = (async () => {
      try {
        const bytes = await client.downloadFile({ params: { ...params, hash } })
        if ((await hashContent(bytes)) !== hash)
          throw new DamagedFile("Damaged")
        await local.put(bytes).catch((error: unknown) => {
          console.warn("A file could not be stored here:", error)
          held.set(hash, bytes)
        })
        failures.delete(hash)
        remember([hash])
        if (!isStopped) store.set({ arrived: store.getState().arrived + 1 })
        return bytes
      } catch (error) {
        console.warn("A file could not be downloaded:", error)
        onServer.delete(hash)
        // Whoever added it has not sent it yet, and may do so at any moment.
        const isLate = error instanceof ApiError && error.status === 404
        if (isLate) {
          absent.add(hash)
          options.onAnswer([], [hash])
        } else fail(hash, error)
        return null
      } finally {
        downloads.delete(hash)
        countDownloads()
      }
    })()
    downloads.set(hash, done)
    countDownloads()
    return done
  }

  function countDownloads() {
    if (!isStopped) store.set({ downloading: downloads.size })
  }

  function fail(hash: ContentHash, error: unknown) {
    const count = (failures.get(hash)?.count ?? 0) + 1
    const wait = isFinal(error)
      ? FINAL_WAIT_MS
      : Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 2 ** (count - 1))
    failures.set(hash, { error, count, retryAt: Date.now() + wait })
  }
  const mayTry = (hash: ContentHash) =>
    (failures.get(hash)?.retryAt ?? 0) <= Date.now()

  function remember(has: ContentHash[], lacks: ContentHash[] = []) {
    const isNew =
      has.some((hash) => !onServer.has(hash)) ||
      lacks.some((hash) => onServer.has(hash))
    for (const hash of has) onServer.add(hash)
    for (const hash of lacks) onServer.delete(hash)
    if (isNew) options.onAnswer(has, lacks)
  }

  async function upload(hash: ContentHash) {
    const isMeant = () =>
      isConnected && mayWrite && !isStopped && wanted.has(hash)
    await whenUploadsAllow(options.scope, async () => {
      if (!isMeant()) return
      try {
        // Someone else may have signed in meanwhile, in another window.
        if (!(await options.isAdmitted())) throw new Error("Not admitted")
        // Another window may have been faster.
        const { missing } = await client.findMissingFiles({
          params,
          body: { hashes: [hash] },
        })
        const bytes = missing.length > 0 && (await read(hash))
        if (bytes && isMeant()) {
          await client.uploadFile({ params: { ...params, hash }, body: bytes })
        } else if (missing.length > 0) return
        failures.delete(hash)
        remember([hash])
      } catch (error) {
        console.warn("A file could not be uploaded:", error)
        fail(hash, error)
      }
    })
    show()
  }

  /** The files here that the server does not have, as far as we know. */
  let unsent: ContentHash[] = []
  function show() {
    unsent = unsent.filter((hash) => wanted.has(hash) && !onServer.has(hash))
    const { unsent: shown, uploadProblems } = store.getState()
    const next = unsent.flatMap((hash) => {
      const failure = failures.get(hash)
      // One lost connection is nothing to tell anyone.
      const isWorth = failure && (isFinal(failure.error) || failure.count > 1)
      if (!isWorth) return []
      const { error } = failure
      return { hash, error, isFinal: isFinal(error) }
    })
    const isSame =
      shown.length === unsent.length &&
      shown.every((hash, i) => hash === unsent[i]) &&
      uploadProblems.length === next.length &&
      uploadProblems.every(({ error }, i) => error === next[i]!.error)
    if (!isSame && !isStopped) store.set({ unsent, uploadProblems: next })
  }

  /** One round at a time. A change meanwhile starts another. */
  async function work() {
    isStale = true
    if (isWorking) return
    isWorking = true
    clearTimeout(timer)
    timer = undefined
    try {
      while (isStale && !isStopped) {
        isStale = false
        await round()
      }
    } catch (error) {
      console.warn("The files could not be compared with the server:", error)
      later()
    } finally {
      isWorking = false
    }
  }

  function later() {
    if (!isConnected || isStopped) return
    timer ??= setTimeout(
      () => void work(),
      Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 1.3 ** rounds++)
    )
  }

  async function findHere(hashes: ContentHash[]) {
    const here: ContentHash[] = []
    for (const hash of hashes) if (await has(hash)) here.push(hash)
    return here
  }

  async function round() {
    // What nothing used for a while, the server may have deleted.
    remember(
      [],
      [...onServer].filter((hash) => !wanted.has(hash))
    )
    const isKnown = (hash: ContentHash) => onServer.has(hash)
    // Before any answer, because there may never be one.
    unsent = await findHere([...wanted].filter((hash) => !isKnown(hash)))
    show()
    // Once for each connection, also about those it had before.
    const isFirst = isConnected && !isAsked
    let unknown = [...wanted].filter((hash) => isFirst || !isKnown(hash))
    if (isConnected && unknown.length > 0) {
      const { missing } = await client.findMissingFiles({
        params,
        body: { hashes: unknown },
      })
      const isMissing = new Set(missing)
      remember(
        unknown.filter((hash) => !isMissing.has(hash)),
        missing
      )
      unknown = missing
    }
    if (isFirst) isAsked = isConnected
    const here = await findHere(unknown)
    unsent = here
    show()
    if (!isConnected) return

    // They can take minutes, so nothing waits for them.
    for (const hash of mayWrite ? here : []) {
      if (uploads.size === UPLOADS_AT_ONCE) break
      if (uploads.has(hash) || !mayTry(hash)) continue
      uploads.add(hash)
      void upload(hash).finally(() => {
        uploads.delete(hash)
        void work()
      })
    }
    let isDone = true
    for (const hash of wanted) {
      if (!onServer.has(hash)) {
        // Unless this window sends it, someone else may still do so.
        isDone &&= uploads.has(hash)
        continue
      }
      if (await has(hash)) continue
      isDone = false
      if (downloads.size === DOWNLOADS_AT_ONCE) break
      if (downloads.has(hash) || !mayTry(hash)) continue
      void download(hash).finally(() => void work())
    }
    if (!isDone) later()
  }

  const blobs: BlobStore = {
    async put(content) {
      const hash = await local.put(content)
      failures.delete(hash)
      return hash
    },
    async get(hash) {
      const bytes = await read(hash)
      // Older versions can refer to files outside the current project.
      const isThere = wanted.has(hash)
        ? !isAsked || onServer.has(hash)
        : !absent.has(hash)
      if (bytes || !isConnected || !isThere || !mayTry(hash)) return bytes
      const left =
        downloads.size === 0 ? PATIENCE_MS : patientUntil - Date.now()
      if (left <= 0) {
        // It comes in its turn, and then whoever needs it looks again. One that
        // the project does not have any more has no turn.
        if (!wanted.has(hash)) void download(hash)
        return null
      }
      return Promise.race([
        download(hash),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), left)),
      ])
    },
    has,
    delete: (hash) => local.delete(hash),
    list: () => local.list(),
  }

  function lookAtProject() {
    const next = new Set(
      project!.view.files.flatMap((file) =>
        file.kind === "binary" ? [file.blob.hash] : []
      )
    )
    const isSame =
      next.size === wanted.size && [...next].every((hash) => wanted.has(hash))
    if (isSame) return
    wanted = next
    rounds = 0
    void work()
  }

  return {
    blobs,
    getState: store.getState,
    subscribe: store.subscribe,
    mayCome: (hash) =>
      !isStopped &&
      isConnected &&
      (downloads.has(hash) ||
        (wanted.has(hash) && onServer.has(hash) && mayTry(hash))),
    follow(next) {
      project = next
      stopFollowing = project.onChange(({ view }) => {
        if (view) lookAtProject()
      })
      lookAtProject()
    },
    setConnected(next) {
      if (next === isConnected) return
      isConnected = next
      isAsked = false
      absent.clear()
      rounds = 0
      store.set({ isConnected })
      if (next) void work()
    },
    async hasUnsent() {
      for (const hash of wanted) {
        if (onServer.has(hash)) continue
        // What cannot be looked up may be here.
        const isHere = held.has(hash) || local.has(hash).catch(() => true)
        if (await isHere) return true
      }
      return false
    },
    setMayWrite(next) {
      if (next === mayWrite) return
      mayWrite = next
      void work()
    },
    retry() {
      failures.clear()
      rounds = 0
      show()
      void work()
    },
    stop() {
      isStopped = true
      clearTimeout(timer)
      stopFollowing()
    },
  }
}

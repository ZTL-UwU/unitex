import type { ProjectId } from "@unitex/project-model"
import type { Project, Role } from "@unitex/server-api"

import { onProjectsChanged } from "../projects.ts"
import { createStore, type Store } from "../store.ts"
import type { AccountCopies } from "./account-copies.ts"
import {
  within,
  type ServerConnection,
  type ServerState,
} from "./connection.ts"
import { canSend, type CopiedProject } from "./copies.ts"

/** A project of a server, for a list of projects. */
export interface ProjectOnServer {
  id: ProjectId
  name: string
  role: Role
  changedAt: Date
  /** See `ListedProject` of the screens. */
  note?: "not-here" | "unsent" | "only-here" | "lost"
}

export interface ProjectListState {
  /**
   * Null while they load, and if nobody is signed in. Without a connection, it
   * is what this device knows from last time.
   */
  projects: readonly ProjectOnServer[] | null
  /** The server has listed them, or failed to. Until then, some can be missing. */
  hasAnswered: boolean
  /** Why the server did not list them. It is asked again. */
  problem: { error: unknown } | null
}

export interface ServerProjectList extends Store<ProjectListState> {
  reload(): void
  /**
   * Keeps the list up to date while someone looks at it, and sends what was
   * typed offline and closed. Returns how to stop.
   */
  follow(): () => void
}

/** Such as while the server starts again. */
const RETRY_MS = 10_000
/** A slow line with many projects takes a while, but not this long. */
const LIST_MS = 30_000
/** A file that the server refuses is not sent over and over. */
const LONGEST_RETRY_MS = 5 * 60_000

const nothing: ProjectListState = {
  projects: null,
  hasAnswered: false,
  problem: null,
}

/** The projects of whoever is signed in on one server. */
export function createProjectList(
  server: ServerConnection,
  copies: AccountCopies
): ServerProjectList {
  const store = createStore<ProjectListState>(nothing)
  const accountNow = () => server.getState().account
  /** Whose projects the list has. */
  let of: string | undefined
  let latest = 0
  /** The last one that the list shows. An older one has nothing to add. */
  let shown = 0
  /** The answer of the server ends with the copies too. */
  let isBusy = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let followers = 0
  let stop = () => {}

  function reset() {
    of = undefined
    shown = ++latest
    isBusy = false
    store.set(nothing)
  }
  // Nobody sees the projects of whoever was signed in before, also if they left
  // while nobody looked at the list.
  server.subscribe(() => {
    if (of !== undefined && accountNow()?.id !== of) reset()
  })

  /**
   * What this device has comes from the disk, and so mostly at once. It is there
   * also while the server says nothing.
   */
  async function load(isAsking: boolean) {
    const { status, account } = server.getState()
    if (!account || (isBusy && !isAsking)) return
    clearTimeout(retryTimer)
    const number = ++latest
    isBusy = isAsking
    const { copies: offline } = copies.homeOf(account)
    if (!isAsking) return show(null)
    const asked = server.client.listProjects()
    try {
      await show(await within(LIST_MS, asked))
    } catch (error) {
      console.warn("The projects on the server could not be loaded:", error)
      await show(null, { error })
      // Better late than never. If it was refused, that is known already.
      asked.then(show, () => {})
    }

    async function show(
      listed: Project[] | null,
      problem: ProjectListState["problem"] = null
    ) {
      // Someone else may have signed in meanwhile. Theirs is another list.
      if (!account || accountNow()?.id !== account.id) listed = null
      if (listed) await offline.follow(listed).catch(console.warn)
      const known = await offline.list().catch((error: unknown) => {
        console.warn("The offline copies could not be read:", error)
        return []
      })
      if (number === latest) isBusy = false
      if (number < shown) return
      shown = number
      if (!account || accountNow()?.id !== account.id) return
      // Without the storage of this device, the server's own list has to do.
      const isPoor = known.length === 0 && !listed && of === account.id
      of = account.id
      store.set({
        ...(isPoor ? {} : { projects: merge(listed, known, status) }),
        ...(isAsking && { problem, hasAnswered: true }),
      })
      if (isAsking) clearTimeout(retryTimer)
      if (problem && followers > 0) retryTimer = setTimeout(reload, RETRY_MS)
    }
  }
  const reload = () => void load(server.getState().status === "ready")

  /** Until everything is sent, and for as long as this account is signed in. */
  function sendUnsent(): () => void {
    const { status, account } = server.getState()
    if (status !== "ready" || !account) return () => {}
    let isGone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = RETRY_MS
    const send = async () => {
      clearTimeout(timer)
      const isDone = await copies.sendUnsent(account).catch((error) => {
        console.warn("Changes could not be sent:", error)
        return false
      })
      clearTimeout(timer)
      if (isDone || isGone) return
      timer = setTimeout(onOnline, wait)
      wait = Math.min(2 * wait, LONGEST_RETRY_MS)
    }
    const onOnline = () => void send()
    onOnline()
    addEventListener("online", onOnline)
    return () => {
      isGone = true
      clearTimeout(timer)
      removeEventListener("online", onOnline)
    }
  }

  function start(): () => void {
    let before = ""
    let stopSending = () => {}
    const onServer = () => {
      const { status, account } = server.getState()
      const now = `${status} ${account?.id}`
      if (now === before) return
      before = now
      stopSending()
      if (account?.id !== of) reset()
      reload()
      stopSending = sendUnsent()
    }
    onServer()
    const stopWatching = server.subscribe(onServer)
    addEventListener("focus", reload)
    // Only the copies: whoever changed them has asked the server.
    const stopFollowing = onProjectsChanged(() => void load(false))
    return () => {
      stopWatching()
      stopSending()
      stopFollowing()
      removeEventListener("focus", reload)
      clearTimeout(retryTimer)
    }
  }

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    reload,
    follow() {
      if (followers++ === 0) stop = start()
      return () => {
        if (--followers === 0) stop()
      }
    },
  }
}

/** `listed` is null if the server did not say anything. */
function merge(
  listed: Project[] | null,
  known: CopiedProject[],
  status: ServerState["status"]
): ProjectOnServer[] {
  const copyOf = new Map(known.map((copy) => [copy.id, copy]))
  const noteOf = (copy: CopiedProject | undefined): ProjectOnServer["note"] =>
    copy?.isLost
      ? "lost"
      : copy?.hasUnsent
        ? canSend(copy)
          ? "unsent"
          : "only-here"
        : status !== "ready" && !copy?.isHere
          ? "not-here"
          : undefined
  const isListed = new Set(listed?.map(({ id }) => id))
  const others = listed
    ? known.filter(({ id, isLost }) => isLost && !isListed.has(id))
    : known
  return [...(listed ?? []), ...others].map(
    ({ id, name, updatedAt, role }) => ({
      id,
      name,
      role,
      changedAt: new Date(updatedAt),
      note: noteOf(copyOf.get(id)),
    })
  )
}

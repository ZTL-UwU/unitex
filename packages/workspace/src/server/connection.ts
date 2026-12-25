import {
  checkServer,
  createClient,
  type Account,
  type AnswerOf,
  type Client,
  type Fetch,
  type Routes,
} from "@unitex/server-api"

import { createStore, type Store } from "../store.ts"

export type SignInOptions = AnswerOf<Routes["getSignInOptions"]>

export type ServerState =
  | { status: "checking" }
  /** The app is served as plain files, so there is nothing to sign in to. */
  | { status: "none" }
  | { status: "unreachable" }
  /** The two speak no common API version. `part` is what needs an update. */
  | { status: "outdated"; part: "app" | "server" }
  | { status: "ready"; account: Account | null; options: SignInOptions }

export interface ServerConnection extends Store<ServerState> {
  readonly client: Client
  /** Asks again who is signed in, or whether the server is back. */
  refresh(): Promise<void>
  /** Call it after signing in or out. Other windows then look too. */
  accountChanged(): Promise<void>
  close(): void
}

/** After this, a server that says nothing counts as unreachable. */
const PATIENCE_MS = 10_000

/**
 * Finds out whether a unitex server is behind this app, and who is signed in.
 * It looks again when someone comes back to the window.
 */
export function connectToServer({
  origin = "",
  fetch: send = (url, init) => fetch(url, init),
}: { origin?: string; fetch?: Fetch } = {}): ServerConnection {
  const store = createStore<{ server: ServerState }>({
    server: { status: "checking" },
  })
  const getState = () => store.getState().server

  const client = createClient({
    origin,
    fetch: async (url, init) => {
      const response = await send(url, init)
      const state = getState()
      // The session has ended, or was ended from another device.
      if (response.status === 401 && state.status === "ready" && state.account)
        void refresh()
      return response
    },
  })

  /** Whether there is a server, or null if there is one that we understand. */
  const findServer = async (): Promise<ServerState | null> => {
    let answered = false
    try {
      const agreement = await checkServer({
        origin,
        fetch: async (url, init) => {
          const response = await within(PATIENCE_MS, send(url, init))
          // Such an answer comes from a proxy whose server is down.
          answered = response.status < 500
          return response
        },
      })
      return agreement.ok
        ? null
        : { status: "outdated", part: agreement.outdated }
    } catch {
      // An answer that is not a version comes from a server of plain files.
      return { status: answered ? "none" : "unreachable" }
    }
  }

  const look = async (): Promise<ServerState> => {
    const before = getState()
    if (before.status === "none") return before
    if (before.status !== "ready") {
      const other = await findServer()
      if (other) return other
    }
    try {
      const [{ account }, options] = await within(
        PATIENCE_MS,
        Promise.all([client.getSession(), client.getSignInOptions()])
      )
      return { status: "ready", account, options }
    } catch (error) {
      console.warn("The server did not say who is signed in:", error)
      // Whatever needs the server will say that it cannot be reached.
      return before.status === "ready" ? before : { status: "unreachable" }
    }
  }

  let latest = 0
  const refresh = async () => {
    const number = ++latest
    const next = await look()
    // A later one may know more, such as that someone has just signed in.
    if (number !== latest) return
    if (JSON.stringify(next) !== JSON.stringify(getState())) {
      store.set({ server: next })
    }
  }

  const channel = new BroadcastChannel("unitex-account")
  const onFocus = () => void refresh()
  channel.onmessage = onFocus
  addEventListener("focus", onFocus)
  void refresh()

  return {
    client,
    getState,
    subscribe: store.subscribe,
    refresh,
    accountChanged() {
      channel.postMessage(null)
      return refresh()
    },
    close() {
      latest = Infinity
      channel.close()
      removeEventListener("focus", onFocus)
    },
  }
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer in ${ms} ms`)), ms)
  })
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer))
}

import {
  accountSchema,
  checkServer,
  createClient,
  sendFile,
  type Account,
  type AnswerOf,
  type Client,
  type Fetch,
  type Routes,
} from "@unitex/server-api"

import type { Bytes } from "@unitex/project-model"

import { createStore, type Store } from "../store.ts"
import type { SocketClass } from "./sync-socket.ts"

export type SignInOptions = AnswerOf<Routes["getSignInOptions"]>

/**
 * `account` is who was signed in when the server last said so. Their offline
 * copies open while there is no answer. Only `ready` knows that it is so now.
 */
export type ServerState =
  | { status: "checking"; account: Account | null }
  /**
   * The app is served as plain files, so there is nothing to sign in to. Only
   * if that is certain, because it hides the offline copies.
   */
  | { status: "none"; account: null }
  | {
      status: "unreachable"
      account: Account | null
      /** If more is known than that there is no answer. */
      why?: WhyUnreachable
    }
  /** The two speak no common API version. `part` is what needs an update. */
  | { status: "outdated"; part: "app" | "server"; account: Account | null }
  | { status: "ready"; account: Account | null; options: SignInOptions }

/**
 * - `certificate`: the connection is not safe, so nothing was sent.
 * - `moved`: the address leads to another server now.
 * - `not-unitex`: something else answers there.
 */
export type WhyUnreachable = "certificate" | "moved" | "not-unitex"

/** What a `fetch` of ours rejects with if it knows more than the browser's. */
export class NoAnswer extends TypeError {
  readonly why: WhyUnreachable | undefined

  constructor(message: string, why?: WhyUnreachable) {
    super(message)
    this.why = why
  }
}

export interface ServerConnection extends Store<ServerState> {
  readonly client: Client
  /** In place of the browser's own, see `ConnectionOptions`. */
  readonly socket?: SocketClass
  /** Such as `https://unitex.example`. */
  readonly origin: string
  /** Asks again who is signed in, or whether the server is back. */
  refresh(): Promise<void>
  /** Call it after signing in. Other windows then look too. */
  accountChanged(): Promise<void>
  /** Call it after signing out. Holds in all windows at once. */
  signedOut(): void
  close(): void
}

/** After this, a server that says nothing counts as unreachable. */
export const PATIENCE_MS = 10_000

const FIRST_WAIT_MS = 5000
const LONGEST_WAIT_MS = 60_000

/** A server of plain files can answer with the app's own page. */
const isAppPage = (text: string) =>
  text.includes('name="application-name" content="unitex"')

const ACCOUNT_KEY = "unitex-account"

/** Who used this browser last. It is no secret that would let anyone in. */
function readAccount(origin: string): Account | null {
  try {
    const known: unknown = JSON.parse(
      localStorage.getItem(`${ACCOUNT_KEY} ${origin}`) ?? "null"
    )
    return accountSchema.safeParse(known).data ?? null
  } catch {
    return null
  }
}

function writeAccount(origin: string, account: Account | null): void {
  const key = `${ACCOUNT_KEY} ${origin}`
  try {
    if (account) localStorage.setItem(key, JSON.stringify(account))
    else localStorage.removeItem(key)
  } catch {
    // Then nothing opens without a connection.
  }
}

/** For a server that this device has nothing to do with any more. */
export const forgetAccount = (origin: string): void =>
  writeAccount(origin, null)

export interface ConnectionOptions {
  /** Left out for the server that this page comes from, if one does. */
  origin?: string
  /**
   * Both for a page that must not reach a network. `fetch` rejects without an
   * answer, best with `NoAnswer`.
   */
  fetch?: Fetch
  socket?: SocketClass
  /** Someone added this server, so it is certain that there is one. */
  isKnown?: boolean
}

/** `redirected` is missing if only the browser's own `fetch` can know it. */
type Answer = Awaited<ReturnType<Fetch>> & { redirected?: boolean }

async function putInStorage(link: string, body: Bytes): Promise<void> {
  // No header, which the bucket's CORS policy would have to allow.
  const { ok, status } = await fetch(link, { method: "PUT", body })
  if (!ok) throw new NoAnswer(`The storage answered with ${status}`)
}

/**
 * Finds out whether a unitex server is behind this app, and who is signed in.
 * It looks again when someone comes back to the window.
 */
export function connectToServer({
  origin = "",
  fetch: ownFetch,
  socket,
  isKnown = false,
}: ConnectionOptions = {}): ServerConnection {
  const send: (...of: Parameters<Fetch>) => Promise<Answer> =
    ownFetch ??
    // Signing out promises that no copy of a file stays in the browser.
    ((url, init) => fetch(url, { ...init, cache: "no-store" }))
  const home = origin || location.origin
  const store = createStore<{ server: ServerState }>({
    server: { status: "checking", account: readAccount(home) },
  })
  const getState = () => store.getState().server
  const setState = (server: ServerState) => {
    if (JSON.stringify(server) === JSON.stringify(getState())) return
    if (server.status === "ready") writeAccount(home, server.account)
    store.set({ server })
  }

  const noticeEnd = (status: number | undefined) => {
    const state = getState()
    // The session has ended, or was ended from another device.
    if (status === 401 && state.status === "ready" && state.account)
      void refresh()
  }
  const plain = createClient({
    origin,
    fetch: async (url, init) => {
      const response = await send(url, init)
      // The server allowed it, so it is the storage that refuses. That can pass.
      if (response.redirected && !response.ok) {
        throw new NoAnswer(`The storage answered with ${response.status}`)
      }
      noticeEnd(response.status)
      return response
    },
  })
  const client: Client = {
    ...plain,
    // The desktop app's main process does this by itself, because its page can
    // reach no other address.
    ...(!ownFetch && {
      uploadFile: (input) => sendFile(plain, input, putInStorage),
    }),
  }

  /** Whether there is a server, or null if there is one that we understand. */
  const findServer = async (): Promise<ServerState | null> => {
    let isPlain = false
    // Also one that this window forgot, or did not know yet.
    const account = getState().account ?? readAccount(home)
    try {
      const agreement = await checkServer({
        origin,
        fetch: async (url, init) => {
          const [{ ok, status }, bytes] = await within(
            PATIENCE_MS,
            send(url, init).then(
              async (response) =>
                [response, await response.arrayBuffer()] as const
            )
          )
          const text = new TextDecoder().decode(bytes)
          // Anything else can come from a proxy whose server is down, or from
          // a network that wants people to sign in first.
          isPlain = status === 404 || (status === 200 && isAppPage(text))
          const json = async (): Promise<unknown> => JSON.parse(text)
          return { ok, status, json, arrayBuffer: async () => bytes }
        },
      })
      return agreement.ok
        ? null
        : { status: "outdated", part: agreement.outdated, account }
    } catch (error) {
      if (isPlain && !account && !isKnown) {
        return { status: "none", account: null }
      }
      const why =
        isPlain && isKnown ? "not-unitex" : (error as Partial<NoAnswer>).why
      return { status: "unreachable", account, ...(why && { why }) }
    }
  }

  const look = async (): Promise<ServerState> => {
    const before = getState()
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
      if (before.status !== "ready") {
        const { why } = error as Partial<NoAnswer>
        const { account } = before
        return { status: "unreachable", account, ...(why && { why }) }
      }
      // It can have moved since, or be another version. For all else, what
      // needs the server will say that it cannot be reached.
      const other = await findServer()
      const isCertain =
        other?.status === "outdated" ||
        (other?.status === "unreachable" && other.why !== undefined)
      return isCertain ? other : before
    }
  }

  let latest = 0
  /** While the server cannot be reached, it is asked again and again. */
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  const refresh = async () => {
    clearTimeout(timer)
    const number = ++latest
    const next = await look()
    // A later one may know more, such as that someone has just signed in.
    if (number !== latest) return
    if (next.status === "ready" && next.account?.id !== readAccount(home)?.id) {
      // Such as after coming back from a sign-in provider. A page of someone
      // else must not go on with this browser's new cookie.
      channel.postMessage("changed")
    }
    setState(next)
    if (next.status === "unreachable") {
      const wait = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 1.5 ** failures++)
      timer = setTimeout(() => void refresh(), wait * (0.5 + Math.random()))
    } else failures = 0
  }

  const forget = () => {
    latest++
    const state = getState()
    if (state.status !== "none") setState({ ...state, account: null })
    writeAccount(home, null)
  }

  // Someone who signs out of one server stays signed in on the others.
  const channel = new BroadcastChannel(`${ACCOUNT_KEY} ${home}`)
  const onFocus = () => void refresh()
  channel.onmessage = ({ data }: MessageEvent<"changed" | "signed-out">) => {
    if (data === "signed-out") forget()
    void refresh()
  }
  addEventListener("focus", onFocus)
  addEventListener("online", onFocus)
  void refresh()

  return {
    client,
    ...(socket && { socket }),
    origin: home,
    getState,
    subscribe: store.subscribe,
    refresh,
    accountChanged() {
      channel.postMessage("changed")
      return refresh()
    },
    signedOut() {
      channel.postMessage("signed-out")
      forget()
    },
    close() {
      latest = Infinity
      clearTimeout(timer)
      channel.close()
      removeEventListener("focus", onFocus)
      removeEventListener("online", onFocus)
    },
  }
}

export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer in ${ms} ms`)), ms)
  })
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer))
}

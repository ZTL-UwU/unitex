import { HocuspocusProvider } from "@hocuspocus/provider"
import {
  closeReasonOf,
  SOURCE_DOCUMENT,
  type CloseReason,
} from "@unitex/server-api"
import type * as Y from "yjs"

import { SyncSocket, type SocketClass } from "./sync-socket.ts"

/** Who the server takes this browser for, asked before each connection. */
export type Admission = "ok" | "signed-out" | "unreachable"

export type LinkEnd = Exclude<CloseReason, "try-again" | "too-many">

export interface LinkOptions {
  /** `wss://…`, with the path from `syncPath`. */
  url: string
  /** In place of the browser's own. */
  socket?: SocketClass
  doc: Y.Doc
  admit: () => Promise<Admission>
  /** Whether the server takes edits. Again when that changes. */
  onScope: (mayWrite: boolean) => void
  /** The document has everything that the server had. */
  onSynced: () => void
  /** The server has stored everything that the document has now. */
  onAllStored: () => void
  onStatus: (isConnected: boolean) => void
  /** One attempt came to nothing. There will be others. */
  onFailed: () => void
  /** No more attempts, until `retry`. */
  onEnd: (end: LinkEnd) => void
}

/** The answer to a ping, as the provider sends it. */
const PONG = new Uint8Array([10])

/** The connection of one window to one document on the server. */
export interface Link {
  /** The origin of edits that came from the server. It has the awareness. */
  readonly provider: HocuspocusProvider
  start(): void
  /** Tries now and not later, also after the end. */
  retry(): void
  stop(): void
}

/** The server pings every 10 seconds. */
const SILENCE_MS = 25_000
const MAX_SILENCE_MS = 200_000
/** Older than this, and a connection is probably dead after a sleep. */
const STALE_MS = 12_000
const CHECK_MS = 5000
/** Coming back to the window does not cause more attempts than this. */
const BETWEEN_ATTEMPTS_MS = 2000
/** Nor does it end one that may still work. */
const ATTEMPT_MS = 10_000
/** A connection that lasted this long was a good one. */
const GOOD_MS = 10_000
const FIRST_WAIT_MS = 5000
const MAX_WAIT_MS = 30_000

/**
 * How long to wait after some failures in a row. Never the same for two
 * clients, because a server that restarts loses all of them at once.
 */
export function waitBefore(failures: number, random = Math.random()): number {
  const longest = Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 1.6 ** (failures - 1))
  return longest * (0.1 + 0.9 * random)
}

/**
 * Keeps a document in sync. The provider speaks the protocol. When to connect
 * is decided here, because the provider:
 *
 * - comes back exactly one second after each loss, so all clients at once,
 * - waits for ever if a connection opens and nothing at all arrives,
 * - does not notice that the computer was asleep, or is online again.
 */
export function createLink(options: LinkOptions): Link {
  const { url, doc, admit } = options
  const socket = new SyncSocket({
    url,
    WebSocketPolyfill: options.socket,
    autoConnect: false,
    maxAttempts: 1,
    // This decides about silence itself, and waits longer for large documents.
    // It is the longest time that a timer can have.
    messageReconnectTimeout: 2 ** 31 - 1,
  })
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: SOURCE_DOCUMENT,
    document: doc,
  })

  let isRunning = false
  let isStopped = false
  /** From the first message of the server on. */
  let isConnected = false
  /** While a WebSocket is there or on its way. */
  let isTrying = false
  /** Counts attempts, so that a late answer of an old one is noticed. */
  let attempt = 0
  let startedAt = 0
  let connectedAt = 0
  let heardAt = 0
  let checkedAt = Date.now()
  let failures = 0
  let patience = SILENCE_MS
  let hasSynced = false
  let wasSignedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function setConnected(now: boolean) {
    if (now === isConnected) return
    isConnected = now
    connectedAt = Date.now()
    options.onStatus(now)
  }

  async function connect() {
    clearTimeout(timer)
    const number = ++attempt
    isTrying = true
    startedAt = heardAt = Date.now()
    hasSynced = false
    const admission = await admit()
    if (number !== attempt || !isRunning) return
    if (admission === "signed-out") return end("signed-out")
    if (admission === "unreachable") return failed()
    // Nothing has arrived yet, but the server has just answered.
    startedAt = heardAt = Date.now()
    void socket.connect()
  }

  function failed(wait?: number) {
    attempt++
    isTrying = false
    failures++
    connectIn(wait ?? waitBefore(failures))
    options.onFailed()
  }

  function connectIn(wait: number) {
    clearTimeout(timer)
    timer = setTimeout(() => void connect(), wait)
  }

  function end(reason: LinkEnd) {
    halt()
    options.onEnd(reason)
  }

  function halt() {
    isRunning = false
    isTrying = false
    attempt++
    clearTimeout(timer)
  }

  provider.on("close", ({ event }: { event: { code: number } }) => {
    // It would come back by itself.
    socket.disconnect()
    const wasGood = isConnected && Date.now() - connectedAt > GOOD_MS
    setConnected(false)
    if (!isRunning) return
    if (wasGood) failures = 0
    const reason = closeReasonOf(event.code)
    if (reason === "too-many") return failed(MAX_WAIT_MS * (1 + Math.random()))
    if (reason === "signed-out" && !wasSignedOut) {
      // The browser may have a new session. `admit` finds out.
      wasSignedOut = true
      return void connect()
    }
    if (reason === "try-again" || reason === "signed-out") return failed()
    end(reason)
  })
  socket.on("message", () => (heardAt = Date.now()))
  provider.on("authenticated", ({ scope }: { scope: string }) => {
    if (!isRunning) return
    wasSignedOut = false
    setConnected(true)
    options.onScope(scope === "read-write")
  })
  provider.on("synced", () => {
    if (!isRunning || hasSynced) return
    hasSynced = true
    patience = SILENCE_MS
    options.onSynced()
  })
  // Each connection begins with a count of 1, for all that is here by then. So
  // it is 0 only after the server has answered to that as well.
  provider.on("unsyncedChanges", ({ number }: { number: number }) => {
    if (number === 0 && isConnected) options.onAllStored()
  })

  /** Someone looks at the window again, or the computer woke up. */
  function wake() {
    if (!isRunning) return
    if (isConnected) {
      // One large message can take longer than that to arrive.
      if (Date.now() - heardAt < (hasSynced ? STALE_MS : patience)) return
      socket.drop()
    }
    const since = Date.now() - startedAt
    if (since < (isTrying ? ATTEMPT_MS : BETWEEN_ATTEMPTS_MS)) {
      if (!isTrying) connectIn(BETWEEN_ATTEMPTS_MS - since)
      return
    }
    if (isTrying && socket.webSocket) socket.drop()
    void connect()
  }

  const checking = setInterval(() => {
    const now = Date.now()
    // Timers stop while the computer sleeps.
    const wasAsleep = now - checkedAt > CHECK_MS + STALE_MS
    checkedAt = now
    if (wasAsleep) wake()
    // While the document arrives, no ping does that we could answer, and the
    // server would take us for gone.
    if (isConnected && !hasSynced) socket.send(PONG)
    if (!isRunning || !isTrying) return
    // Browsers do not always end connections when the network is gone.
    const limit = navigator.onLine ? patience : STALE_MS
    if (now - heardAt < limit) return
    // A large document over a slow line looks the same as silence until it is
    // here as a whole. So wait longer each time before the first one is.
    if (isConnected && !hasSynced) {
      patience = Math.min(MAX_SILENCE_MS, patience * 2)
    }
    if (socket.webSocket) socket.drop()
    else failed()
  }, CHECK_MS)

  /**
   * The browser has lost its network, which connections can outlive for long
   * without a word. Those to this computer itself still work.
   */
  async function checkNetwork() {
    if (!isRunning || !isConnected) return
    const number = attempt
    if ((await admit()) !== "unreachable" || navigator.onLine) return
    if (number === attempt && isRunning && isConnected) socket.drop()
  }
  const onOffline = () => void checkNetwork()
  const onVisible = () => {
    if (document.visibilityState === "visible") wake()
  }
  addEventListener("offline", onOffline)
  addEventListener("online", wake)
  addEventListener("pageshow", wake)
  document.addEventListener("visibilitychange", onVisible)

  return {
    provider,
    start() {
      isRunning = true
      provider.attach()
      void connect()
    },
    retry() {
      if (isStopped) return
      failures = 0
      if (isRunning && isConnected) return
      if (isTrying && socket.webSocket) socket.drop()
      isRunning = true
      void connect()
    },
    stop() {
      if (isStopped) return
      isStopped = true
      halt()
      setConnected(false)
      clearInterval(checking)
      removeEventListener("offline", onOffline)
      removeEventListener("online", wake)
      removeEventListener("pageshow", wake)
      document.removeEventListener("visibilitychange", onVisible)
      provider.destroy()
      socket.destroy()
    },
  }
}

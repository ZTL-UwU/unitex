import {
  can,
  closeCodes,
  MAX_DOCUMENT_BYTES,
  SOURCE_DOCUMENT,
  type Account,
  type CloseReason,
  type Role,
} from "@unitex/server-api"
import {
  createDecoder,
  readVarString,
  readVarUint,
  readVarUint8Array,
} from "lib0/decoding"
import type { WebSocket } from "ws"
import * as Y from "yjs"

import {
  costOfBytes,
  costOfOpening,
  costOfTime,
  type Budget,
} from "./budget.ts"
import {
  changedMessage,
  messages,
  pingMessage,
  roleMessage,
  savedMessage,
  syncMessage,
  syncMessages,
} from "./protocol.ts"
import type { Member, Room } from "./room.ts"
import { decodeUpdate, hasUpdate } from "./yjs.ts"

/** A whole document, and the few bytes around it. */
export const MAX_MESSAGE_BYTES = MAX_DOCUMENT_BYTES + 1024
/** It has a few bytes for each time someone opened the project and edited. */
const MAX_STATE_VECTOR_BYTES = 1024 * 1024
/** What someone shares, or a list of those who seem to have left. */
const MAX_PRESENCE_BYTES = 16 * 1024

/** What may wait here before we stop reading from the network. */
const MAX_UNREAD_MESSAGES = 100
const MAX_UNREAD_BYTES = 1024 * 1024
/** What may wait for a slow reader. Room for a document and edits to it. */
export const MAX_UNSENT_BYTES = 1.5 * MAX_DOCUMENT_BYTES

/** A client that is there answers each ping, and a browser by itself. */
const SILENT_MS = 45_000

/** What a client sent cannot come from a working client. */
class Refusal extends Error {
  readonly reason: CloseReason
  constructor(message: string, reason: CloseReason = "refused") {
    super(message)
    this.reason = reason
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Refusal("Not JSON")
  }
}

/** What a client says about itself. Null if it is about others. */
function readState(update: Uint8Array) {
  const decoder = createDecoder(update)
  // Longer lists say of others that they seem to be gone, such as after the
  // computer was asleep. A client says nothing about itself in those.
  if (readVarUint(decoder) !== 1) return null
  const client = readVarUint(decoder)
  readVarUint(decoder)
  return { client, state: readVarString(decoder) }
}

const saved = savedMessage(SOURCE_DOCUMENT)

/** One WebSocket of someone who may open the project. */
export class Connection implements Member {
  readonly room: Room
  readonly account: Account
  readonly session: string
  private role: Role
  private readonly socket: WebSocket

  private isOpen = true
  private isStopping = false
  private heardAt = Date.now()

  private readonly unread: Uint8Array[] = []
  private unreadBytes = 0
  private isReading = false
  private readonly budget: Budget

  // The provider only counts answers, so each edit that it counted gets one.
  // It starts to count when it sends its state vector. If it sent an edit
  // before that, the answer to `askForMissing` holds it too.
  private isCounting = false
  /** Edits that were not taken in, for whatever reason, and got no answer. */
  private unanswered = 0
  /**
   * How often we asked for what is missing here. The answer holds everything
   * that the client has. True if the provider counts it, as after connecting.
   */
  private readonly asked: boolean[] = []

  /** What this client last shared, as it sent it. */
  private shared = ""

  private readonly onWork: () => Promise<void> | undefined
  private readonly onClose: () => void

  constructor(options: {
    socket: WebSocket
    room: Room
    account: Account
    session: string
    role: Role
    budget: Budget
    /** Before anything that someone does. It may have to wait. */
    onWork: () => Promise<void> | undefined
    onClose: () => void
  }) {
    const { socket, room } = options
    this.socket = socket
    this.room = room
    this.account = options.account
    this.session = options.session
    this.role = options.role
    this.budget = options.budget
    this.onWork = options.onWork
    this.onClose = options.onClose

    socket.on("message", (data: Buffer, isBinary) => {
      this.heardAt = Date.now()
      if (!this.isOpen || this.isStopping) return
      if (!isBinary) return this.close("refused")
      this.unread.push(data)
      this.unreadBytes += data.length
      if (
        this.unread.length > MAX_UNREAD_MESSAGES ||
        this.unreadBytes > MAX_UNREAD_BYTES
      ) {
        socket.pause()
      }
      void this.read()
    })
    // Such as a message that is too large. `ws` then closes the connection.
    socket.on("error", () => {})
    socket.on("close", () => this.end())
    const isLoading = !room.isReady
    room.enter(this)
    if (isLoading) {
      room.ready().then(
        () => this.budget.spend(costOfOpening(room.loadingMs)),
        () => {}
      )
    }
  }

  private end(): void {
    if (!this.isOpen) return
    this.isOpen = false
    this.unread.length = 0
    this.room.leave(this)
    this.onClose()
  }

  get mayWrite(): boolean {
    return can(this.role, "edit")
  }

  /** Takes effect at once, also for edits that have arrived already. */
  setRole(role: Role): void {
    if (role === this.role) return
    const { mayWrite } = this
    this.role = role
    if (mayWrite === this.mayWrite) return this.projectChanged()
    this.send(roleMessage(SOURCE_DOCUMENT, this.mayWrite))
    this.room.presence.update(this)
    // Asks for what was ignored before.
    if (this.mayWrite) {
      this.room.read((doc) => this.askForMissing(doc, false)).catch(() => {})
    }
  }

  /** Tells the client to ask for the name of the project and its role. */
  projectChanged(): void {
    this.send(changedMessage(SOURCE_DOCUMENT))
  }

  send(message: Uint8Array): void {
    const { socket } = this
    if (!this.isOpen) return
    if (
      socket.bufferedAmount &&
      socket.bufferedAmount + message.length > MAX_UNSENT_BYTES
    ) {
      // A code would arrive behind all of that. When the client comes back, it
      // gets the document as it is then.
      socket.terminate()
      this.end()
      return
    }
    socket.send(message)
  }

  close(reason: CloseReason): void {
    this.end()
    // Otherwise we would not see the other side close it as well.
    this.socket.resume()
    this.socket.close(closeCodes[reason], reason)
  }

  /** What arrives from now on gets no answer, so the client sends it again. */
  stopReading(): void {
    this.isStopping = true
  }

  /** Call this every few seconds. Finds connections that broke silently. */
  ping(): void {
    if (Date.now() - this.heardAt > SILENT_MS) this.socket.terminate()
    else this.send(pingMessage)
  }

  /** Handles messages in the order in which they came. */
  private async read(): Promise<void> {
    if (this.isReading) return
    this.isReading = true
    try {
      while (this.unread.length) {
        const { room, budget } = this
        budget.spend(1 + costOfBytes(this.unread[0]!.length))
        await budget.available()
        if (!this.unread.length) return
        // Before the room is asked, which can change in the meantime.
        if (!this.isRoutine(this.unread[0]!)) await this.onWork()
        while (!room.isOpenForEdits) {
          await room.until(() => room.isOpenForEdits)
        }
        const message = this.unread.shift()
        if (!message || !this.isOpen || this.isStopping) return
        this.heardAt = Date.now()
        this.unreadBytes -= message.length
        await this.handle(message)
        if (!this.unread.length) this.socket.resume()
      }
    } catch (error) {
      // If the room failed, it has closed this.
      if (!this.isOpen) return
      console.warn(`Closed a connection: ${(error as Error).message}`)
      this.close(error instanceof Refusal ? error.reason : "refused")
    } finally {
      this.isReading = false
    }
  }

  /**
   * Whether a client sends this by itself, also when nobody is there. It has no
   * effect, or tells the others only what they know.
   */
  private isRoutine(message: Uint8Array): boolean {
    if (message.length === 1 && message[0] === messages.pong) return true
    try {
      const decoder = createDecoder(message)
      readVarString(decoder)
      if (readVarUint(decoder) !== messages.awareness) return false
      const update = readVarUint8Array(decoder)
      if (update.length > MAX_PRESENCE_BYTES) return false
      const given = readState(update)
      if (!given) return true
      // The others may have stopped seeing it, and then this would change that.
      const client = this.room.presence.clientOf(this)
      if (client === undefined) return false
      return given.client !== client || given.state === this.shared
    } catch {
      return false
    }
  }

  /** Answers with a promise if the next message has to wait for it. */
  private handle(message: Uint8Array): Promise<void> | void {
    if (message.length === 1 && message[0] === messages.pong) {
      return this.room.presence.renew(this)
    }
    const decoder = createDecoder(message)
    if (readVarString(decoder) !== SOURCE_DOCUMENT) {
      throw new Refusal("There is no such document")
    }
    switch (readVarUint(decoder)) {
      case messages.auth:
        // The cookie has said who it is. The client waits for this answer.
        this.send(roleMessage(SOURCE_DOCUMENT, this.mayWrite))
        break
      case messages.sync:
        return this.sync(readVarUint(decoder), readVarUint8Array(decoder))
      case messages.awareness:
        this.shareStates(readVarUint8Array(decoder))
        break
      case messages.queryAwareness:
        this.room.presence.greet(this)
        break
      case messages.close:
        this.end()
        this.socket.close(1000)
        break
      default:
        throw new Refusal("There is no such message")
    }
  }

  private sync(type: number, payload: Uint8Array): Promise<void> | void {
    switch (type) {
      case syncMessages.stateVector: {
        if (payload.length > MAX_STATE_VECTOR_BYTES) {
          throw new Refusal("Not a state vector")
        }
        this.isCounting = true
        return this.room.read((doc) => {
          this.sendMissing(doc, payload)
          this.askForMissing(doc, true)
          this.room.presence.greet(this)
        })
      }
      case syncMessages.update: {
        const isTakenIn = this.takeIn(payload)
        if (!this.isCounting) break
        if (isTakenIn) this.answer(1)
        else {
          this.unanswered++
          // Someone typed right after connecting, before we have what they
          // typed while they had no connection.
          if (this.mayWrite && !this.asked.length) {
            this.askForMissing(this.room.current, false)
          }
        }
        break
      }
      case syncMessages.missing: {
        const isCounted = this.asked.shift() ?? true
        if (isCounted) this.unanswered++
        if (!this.takeIn(payload)) break
        this.answer(this.unanswered)
        this.unanswered = 0
        break
      }
      default:
        throw new Refusal("There is no such kind of sync message")
    }
  }

  /** Sends what someone does not have who has `stateVector`. */
  private sendMissing(doc: Y.Doc, stateVector: Uint8Array): void {
    const { updates } = this.room
    const hasNothing = stateVector.length === 1 && stateVector[0] === 0
    // One by one, because merged they can be too much for a browser.
    const missing =
      hasNothing && updates.length
        ? updates
        : [Y.encodeStateAsUpdate(doc, stateVector)]
    missing.forEach((update, i) => {
      this.budget.spend(costOfBytes(update.length))
      // The client is up to date with the one that is called missing.
      const type = i === missing.length - 1 ? "missing" : "update"
      this.send(syncMessage(SOURCE_DOCUMENT, type, update))
    })
  }

  private askForMissing(doc: Y.Doc, isCounted: boolean): void {
    this.asked.push(isCounted)
    const has = Y.encodeStateVector(doc)
    this.send(syncMessage(SOURCE_DOCUMENT, "stateVector", has))
  }

  /** Whether the document has all of the update now. */
  private takeIn(payload: Uint8Array): boolean {
    if (!this.mayWrite) {
      // The editor repairs what it opens, so this need not be a mistake.
      const update = decodeUpdate(payload)
      if (!update) throw new Refusal("Not an edit")
      return hasUpdate(this.room.current, update)
    }
    const start = performance.now()
    const outcome = this.room.apply(payload, this)
    let ms = performance.now() - start
    // Then the room loads the document again.
    if (!this.room.isReady) ms += this.room.loadingMs
    this.budget.spend(costOfTime(ms))
    if (outcome === "refused") throw new Refusal("Not a sound edit")
    if (outcome === "too-large") {
      throw new Refusal("The document is full", "too-large")
    }
    return outcome === "applied"
  }

  /** Acknowledges edits once everything up to here is in the database. */
  private answer(count: number): void {
    void this.room.stored().then(
      () => {
        for (let i = 0; i < count; i++) this.send(saved)
      },
      // The room failed, and has closed this.
      () => {}
    )
  }

  private shareStates(update: Uint8Array): void {
    if (update.length > MAX_PRESENCE_BYTES) {
      throw new Refusal("Too much to share")
    }
    const given = readState(update)
    if (!given) return
    const start = performance.now()
    const { client, state } = given
    this.room.presence.set(this, client, parseJson(state))
    if (this.room.presence.clientOf(this) === client) this.shared = state
    this.budget.spend(costOfTime(performance.now() - start))
  }
}

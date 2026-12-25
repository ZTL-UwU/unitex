import {
  createDecoder,
  readVarString,
  readVarUint,
  readVarUint8Array,
} from "lib0/decoding"
import {
  createEncoder,
  toUint8Array,
  writeVarString,
  writeVarUint,
  writeVarUint8Array,
} from "lib0/encoding"
import * as Y from "yjs"

/** Everything that one document has, another one has too. */
export function hasAll(doc: Y.Doc, other: Y.Doc): boolean {
  const both = new Y.Doc()
  Y.applyUpdate(both, Y.encodeStateAsUpdate(doc))
  const before = Y.snapshot(both)
  Y.applyUpdate(both, Y.encodeStateAsUpdate(other))
  const isSame = Y.equalSnapshots(before, Y.snapshot(both))
  return isSame && !isIncomplete(both)
}

const isIncomplete = ({ store }: Y.Doc) =>
  store.pendingStructs !== null || store.pendingDs !== null

const message = (type: number, ...parts: (number | string | Uint8Array)[]) => {
  const encoder = createEncoder()
  writeVarString(encoder, "source")
  for (const part of [type, ...parts]) {
    if (typeof part === "number") writeVarUint(encoder, part)
    else if (typeof part === "string") writeVarString(encoder, part)
    else writeVarUint8Array(encoder, part)
  }
  return toUint8Array(encoder)
}

/**
 * Answers in the page as `apps/server/src/sync/connection.ts` does, over a
 * network that is slow and breaks. All connections are of one person.
 */
export class SyncServer {
  readonly doc = new Y.Doc()
  mayWrite = true
  readonly connections = new Set<Connection>()

  setRole(mayWrite: boolean) {
    if (mayWrite === this.mayWrite) return
    this.mayWrite = mayWrite
    for (const connection of this.connections) connection.roleChanged()
  }

  /** Someone's edit, for everyone but the connection that it came from. */
  add(update: Uint8Array, from?: Connection) {
    Y.applyUpdate(this.doc, update)
    for (const other of this.connections) {
      if (other !== from) other.socket.receive(message(0, 2, update))
    }
  }

  cut() {
    for (const { socket } of [...this.connections]) socket.end(1006)
  }

  /** What takes the place of `WebSocket`, by the URL. */
  static readonly all = new Map<string, SyncServer>()
}

export class ServerSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  readyState = 0
  binaryType = ""
  #isLate: Promise<void> = Promise.resolve()
  readonly #connection: Connection

  constructor(url: string) {
    super()
    const server = SyncServer.all.get(new URL(url).host)
    if (!server) throw new Error(`No server at ${url}`)
    this.#connection = new Connection(server, this)
    this.later(() => {
      this.readyState = 1
      server.connections.add(this.#connection)
      this.dispatchEvent(new Event("open"))
    })
  }

  /** In order, in either direction, and never once it is closed. */
  later(work: () => void) {
    this.#isLate = this.#isLate
      .then(() => new Promise((done) => setTimeout(done, Math.random() * 12)))
      .then(() => {
        if (this.readyState < 2) work()
      })
  }

  send(data: Uint8Array) {
    const copy = new Uint8Array(data)
    this.later(() => this.#connection.receive(copy))
  }

  receive(data: Uint8Array) {
    this.later(() =>
      this.dispatchEvent(new MessageEvent("message", { data: data.slice() }))
    )
  }

  close() {
    this.end(1000)
  }

  end(code: number) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.#connection.end()
    queueMicrotask(() => this.dispatchEvent(new CloseEvent("close", { code })))
  }
}

class Connection {
  readonly socket: ServerSocket
  readonly #server: SyncServer
  readonly #asked: boolean[] = []
  #unanswered = 0
  #isCounting = false

  constructor(server: SyncServer, socket: ServerSocket) {
    this.#server = server
    this.socket = socket
  }

  end() {
    this.#server.connections.delete(this)
  }

  roleChanged() {
    this.#sendRole()
    if (this.#server.mayWrite) this.#askForMissing(false)
  }

  receive(data: Uint8Array) {
    const decoder = createDecoder(data)
    readVarString(decoder)
    const type = readVarUint(decoder)
    if (type === 2) return this.#sendRole()
    if (type !== 0) return
    const kind = readVarUint(decoder)
    const payload = readVarUint8Array(decoder)
    if (kind === 0) {
      this.#isCounting = true
      const missing = Y.encodeStateAsUpdate(this.#server.doc, payload)
      this.socket.receive(message(0, 1, missing))
      this.#askForMissing(true)
    } else if (kind === 2) {
      const isTakenIn = this.#takeIn(payload)
      if (!this.#isCounting) return
      if (isTakenIn) return this.#answer(1)
      this.#unanswered++
      if (this.#server.mayWrite && this.#asked.length === 0) {
        this.#askForMissing(false)
      }
    } else {
      if (this.#asked.shift() ?? true) this.#unanswered++
      if (!this.#takeIn(payload)) return
      this.#answer(this.#unanswered)
      this.#unanswered = 0
    }
  }

  #sendRole() {
    const scope = this.#server.mayWrite ? "read-write" : "readonly"
    this.socket.receive(message(2, 2, scope))
  }

  #askForMissing(isCounted: boolean) {
    this.#asked.push(isCounted)
    const has = Y.encodeStateVector(this.#server.doc)
    this.socket.receive(message(0, 0, has))
  }

  #takeIn(update: Uint8Array): boolean {
    const { doc, mayWrite } = this.#server
    const next = new Y.Doc()
    Y.applyUpdate(next, Y.encodeStateAsUpdate(doc))
    const before = Y.snapshot(next)
    Y.applyUpdate(next, update)
    if (isIncomplete(next)) return false
    if (Y.equalSnapshots(before, Y.snapshot(next))) return true
    if (!mayWrite) return false
    this.#server.add(update, this)
    return true
  }

  #answer(count: number) {
    for (let i = 0; i < count; i++) this.socket.receive(message(8, 1))
  }
}

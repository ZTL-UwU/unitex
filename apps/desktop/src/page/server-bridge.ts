import type { Fetch } from "@unitex/server-api"
import { projectIdSchema, type Bytes } from "@unitex/project-model"
import { NoAnswer, type SocketClass } from "@unitex/workspace/server"

import type { Desktop } from "../messages.ts"
import type { AddedServer, NoAnswerReason } from "../servers.ts"

type Requests = Pick<Desktop, "askServer">
type Sockets = Pick<
  Desktop,
  "openSocket" | "sendToSocket" | "closeSocket" | "onSocketSaid"
>

export const noAnswer = (reason: NoAnswerReason) =>
  new NoAnswer(
    "The server did not answer",
    reason === "unreachable" ? undefined : reason
  )

/** A message takes all of the buffer behind an array, so this one has its own. */
const alone = (bytes: Uint8Array): Bytes =>
  bytes.byteLength === bytes.buffer.byteLength
    ? (bytes as Bytes)
    : new Uint8Array(bytes)

/**
 * `fetch` to one server, through the main process. That takes the address from
 * its own list, so only the path of `url` counts.
 */
export const fetchThrough =
  (desktop: Requests, server: AddedServer): Fetch =>
  async (url, { method, body }) => {
    if (!url.startsWith(`${server.origin}/`)) throw noAnswer("unreachable")
    const answer = await desktop.askServer({
      server: server.id,
      method,
      path: url.slice(server.origin.length),
      body: typeof body === "string" ? body : body && alone(body),
    })
    if ("problem" in answer) throw noAnswer(answer.problem)
    const { status, body: bytes } = answer
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      arrayBuffer: async () => bytes.slice().buffer,
    }
  }

const PROJECT_IN_PATH = /\/projects\/([^/]+)\/sync$/

/**
 * Makes classes that take the place of `WebSocket`, one for each server. The
 * connections themselves are in the main process.
 */
export function socketsThrough(desktop: Sockets) {
  const open = new Map<number, BridgeSocket>()
  let last = 0
  desktop.onSocketSaid((said) => {
    const socket = open.get(said.socket)
    if (said.is === "open") socket?.opened()
    else if (said.is === "message") socket?.received(said.data)
    else socket?.closed(said.code)
  })

  class BridgeSocket extends EventTarget {
    binaryType: BinaryType = "arraybuffer"
    readyState: WebSocket["readyState"] = WebSocket.CONNECTING
    readonly #number = ++last

    constructor(server: AddedServer, url: string) {
      super()
      const [, id] = PROJECT_IN_PATH.exec(new URL(url).pathname) ?? []
      const project = projectIdSchema.parse(id)
      open.set(this.#number, this)
      desktop
        .openSocket({ socket: this.#number, server: server.id, project })
        .catch(() => this.closed(1006))
    }

    opened(): void {
      if (this.readyState !== WebSocket.CONNECTING) return
      this.readyState = WebSocket.OPEN
      this.dispatchEvent(new Event("open"))
    }

    received(data: Bytes): void {
      if (this.readyState !== WebSocket.OPEN) return
      const { buffer } = data.slice()
      this.dispatchEvent(new MessageEvent("message", { data: buffer }))
    }

    closed(code: number): void {
      open.delete(this.#number)
      if (this.readyState === WebSocket.CLOSED) return
      this.readyState = WebSocket.CLOSED
      this.dispatchEvent(new CloseEvent("close", { code }))
    }

    send(data: Parameters<WebSocket["send"]>[0]): void {
      if (this.readyState !== WebSocket.OPEN) return
      if (!(data instanceof Uint8Array)) throw new TypeError("Only bytes")
      desktop
        .sendToSocket({ socket: this.#number, data: alone(data) })
        // The server never confirms it, so it is sent again.
        .catch(() => this.close())
    }

    close(): void {
      if (this.readyState >= WebSocket.CLOSING) return
      this.readyState = WebSocket.CLOSING
      desktop.closeSocket(this.#number).catch(() => this.closed(1006))
    }
  }

  return (server: AddedServer): SocketClass =>
    class extends BridgeSocket {
      constructor(url: string) {
        super(server, url)
      }
    }
}

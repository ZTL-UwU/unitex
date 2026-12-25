import { HocuspocusProviderWebsocket } from "@hocuspocus/provider"

/** The browser's `WebSocket`, or one that behaves like it. */
export type SocketClass = new (
  url: string
) => Pick<
  WebSocket,
  | "binaryType"
  | "readyState"
  | "send"
  | "close"
  | "addEventListener"
  | "removeEventListener"
>

/**
 * The provider keeps what it cannot send now, and sends it on the next
 * connection. That connection begins with everything the server does not have
 * anyway. The answers to both would count as answers to later edits, and those
 * would then seem to be stored before they are.
 *
 * The server relies on this, so its tests use the same class.
 */
export class SyncSocket extends HocuspocusProviderWebsocket {
  override send(message: unknown): void {
    if (this.webSocket?.readyState === WebSocket.OPEN) super.send(message)
  }

  /** Ends a connection that the browser still believes in. */
  drop(): void {
    this.emit("close", { event: { code: 4408, reason: "silent" } })
  }
}

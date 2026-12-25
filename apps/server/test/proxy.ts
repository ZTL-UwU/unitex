import { once } from "node:events"
import {
  connect,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net"

/** A bad network between a client and a server on this computer. */
export class Proxy {
  /** At most this long for each piece of data. In order, as TCP does it. */
  delayMs = 0
  /** What goes through one of these no longer arrives, and nobody hears. */
  private readonly silenced = new WeakSet<Socket>()
  private readonly sockets = new Set<Socket>()
  private readonly server: Server

  private constructor(host: string, port: number) {
    this.server = createServer((near) => {
      const far = connect(port, host)
      this.pass(near, far)
      this.pass(far, near)
    })
  }

  static async start(host: string, port: number): Promise<Proxy> {
    const proxy = new Proxy(host, port)
    await once(proxy.server.listen(0, "127.0.0.1"), "listening")
    return proxy
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port
  }

  private pass(from: Socket, to: Socket): void {
    this.sockets.add(from)
    let last = Promise.resolve()
    const later = (action: () => void) => {
      const wait = new Promise<void>((done) =>
        this.delayMs
          ? setTimeout(done, Math.random() * this.delayMs)
          : queueMicrotask(done)
      )
      last = Promise.all([last, wait]).then(() => {
        if (!this.silenced.has(from)) action()
      })
    }
    from.on("data", (data) => later(() => to.write(data)))
    from.on("close", () => {
      this.sockets.delete(from)
      later(() => to.destroy())
    })
    from.on("error", () => {})
  }

  /** Ends the connections that are open now. */
  cut(): void {
    for (const socket of this.sockets) socket.resetAndDestroy()
  }

  /** Like a cable that is pulled. New connections work. */
  silence(): void {
    for (const socket of this.sockets) this.silenced.add(socket)
  }

  close(): void {
    this.server.close()
    this.cut()
  }
}

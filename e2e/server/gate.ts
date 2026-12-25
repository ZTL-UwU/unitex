import { once } from "node:events"
import { connect, createServer, type AddressInfo, type Socket } from "node:net"

/** Stands between the browsers and the server, and cuts connections. */
export interface Gate {
  port: number
  /** Ends every connection. New ones work, unless the gate is shut. */
  cut(): void
  /** Lets nobody through. */
  shut(isShut: boolean): void
  /** Keeps connections open and loses what is sent, like a dead line. */
  silence(isSilent: boolean): void
  close(): Promise<void>
}

export async function openGate(port: number, target: number): Promise<Gate> {
  const pairs = new Set<Socket>()
  let isShut = false
  let isSilent = false
  const server = createServer((client) => {
    if (isShut) return void client.destroy()
    const remote = connect(target, "127.0.0.1")
    for (const [from, to] of [
      [client, remote],
      [remote, client],
    ] as const) {
      pairs.add(from)
      from.on("data", (data) => isSilent || to.write(data))
      from.on("error", () => {})
      from.on("close", () => {
        pairs.delete(from)
        to.destroy()
      })
    }
  })
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const cut = () => {
    for (const socket of pairs) socket.destroy()
  }
  return {
    port: (server.address() as AddressInfo).port,
    cut,
    shut(next) {
      isShut = next
      if (next) cut()
    },
    silence: (next) => void (isSilent = next),
    async close() {
      cut()
      server.close()
      await once(server, "close")
    },
  }
}

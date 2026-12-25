import type { ProjectId } from "@unitex/project-model"
import { syncPath } from "@unitex/server-api"

import type { Input } from "../messages.ts"
import type { ServerId } from "../project-key.ts"
import type { SocketSaid } from "../servers.ts"
import type { NetSocket, OpenSocket } from "./server-answer.ts"

/** More than one page needs: an open project has one. */
const maxSockets = 32

/**
 * The connections of one page for editing together. The page names a server and
 * a project, and the address comes from here.
 */
export function createServerSockets({
  originOf,
  open,
  send,
}: {
  originOf: (server: ServerId) => string
  open: OpenSocket
  send: (said: SocketSaid) => void
}) {
  const sockets = new Map<number, { server: ServerId; it: NetSocket }>()

  function connect(
    socket: number,
    server: ServerId,
    project: ProjectId
  ): NetSocket {
    return open(server, originOf(server) + syncPath(project), {
      open: () => send({ is: "open", socket }),
      message: (data) => send({ is: "message", socket, data }),
      closed: (code) => {
        sockets.delete(socket)
        send({ is: "closed", socket, code })
      },
    })
  }

  return {
    open({ socket, server, project }: Input<"openSocket">) {
      if (sockets.has(socket)) throw new Error("The same connection twice")
      if (sockets.size >= maxSockets) {
        return send({ is: "closed", socket, code: 1013 })
      }
      sockets.set(socket, { server, it: connect(socket, server, project) })
    },
    /** What comes too late is gone, as with any connection. */
    send: ({ socket, data }: Input<"sendToSocket">) =>
      sockets.get(socket)?.it.send(data),
    close: (socket: number) => sockets.get(socket)?.it.close(),
    /** Closes those to one server, or all. */
    end(server?: ServerId) {
      for (const entry of [...sockets.values()]) {
        if (server === undefined || entry.server === server) entry.it.close()
      }
    },
  }
}
export type ServerSockets = ReturnType<typeof createServerSockets>

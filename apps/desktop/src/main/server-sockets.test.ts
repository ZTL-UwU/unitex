import { projectIdSchema } from "@unitex/project-model"
import { expect, test, vi } from "vitest"

import { serverIdSchema, type ServerId } from "../project-key.ts"
import type { SocketSaid } from "../servers.ts"
import type { OpenSocket } from "./server-answer.ts"
import { createServerSockets } from "./server-sockets.ts"

const project = projectIdSchema.parse(crypto.randomUUID())
const newServer = () => serverIdSchema.parse(crypto.randomUUID())

function create() {
  const [a, b] = [newServer(), newServer()]
  const origins = new Map([
    [a, "https://a.example"],
    [b, "https://b.example"],
  ])
  const opened: { url: string; on: Parameters<OpenSocket>[2] }[] = []
  const heard: string[] = []
  const said: SocketSaid[] = []
  const sockets = createServerSockets({
    originOf(server: ServerId) {
      const origin = origins.get(server)
      if (!origin) throw new Error("No such server")
      return origin
    },
    open(_, url, on) {
      opened.push({ url, on })
      return {
        send: (data) => void heard.push(`${url.slice(8, 9)}${data.join()}`),
        close: () => on.closed(1000),
      }
    },
    send: (value) => said.push(value),
  })
  return { a, b, sockets, opened, heard, said }
}

test("connects two servers with the same project, each with its own", () => {
  const { a, b, sockets, opened, heard, said } = create()
  sockets.open({ socket: 1, server: a, project })
  sockets.open({ socket: 2, server: b, project })
  expect(opened.map(({ url }) => url)).toEqual([
    `https://a.example/api/v1/projects/${project}/sync`,
    `https://b.example/api/v1/projects/${project}/sync`,
  ])
  sockets.send({ socket: 1, data: new Uint8Array([1]) })
  sockets.send({ socket: 2, data: new Uint8Array([2]) })
  sockets.send({ socket: 3, data: new Uint8Array([3]) })
  expect(heard).toEqual(["a1", "b2"])
  opened[1]!.on.message(new Uint8Array([4]))
  sockets.end(a)
  expect(said).toEqual([
    { is: "message", socket: 2, data: new Uint8Array([4]) },
    { is: "closed", socket: 1, code: 1000 },
  ])
  sockets.send({ socket: 1, data: new Uint8Array([5]) })
  expect(heard).toHaveLength(2)
})

test("refuses servers that nobody added, numbers in use, and too many", () => {
  const { a, sockets, said } = create()
  const open = vi.fn(() =>
    sockets.open({ socket: 0, server: newServer(), project })
  )
  expect(open).toThrow("No such server")
  for (let socket = 0; socket < 40; socket++) {
    sockets.open({ socket, server: a, project })
  }
  expect(said).toHaveLength(8)
  expect(said[0]).toEqual({ is: "closed", socket: 32, code: 1013 })
  expect(() => sockets.open({ socket: 0, server: a, project })).toThrow("twice")
})

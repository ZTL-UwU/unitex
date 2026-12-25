import { projectIdSchema } from "@unitex/project-model"
import { NoAnswer } from "@unitex/workspace/server"
import { expect, test, vi } from "vitest"

import type { Desktop, EventValue } from "../src/messages.ts"
import { fetchThrough, socketsThrough } from "../src/page/server-bridge.ts"
import { serverIdSchema } from "../src/project-key.ts"

const added = (origin: string) => ({
  id: serverIdSchema.parse(crypto.randomUUID()),
  origin,
})
const a = added("https://a.example")
const b = added("https://b.example")
const get = { method: "GET", headers: {} }
const project = projectIdSchema.parse(crypto.randomUUID())

test("asks the main process for a path of one server, and nothing else", async () => {
  const askServer = vi.fn<Desktop["askServer"]>(async () => ({
    status: 404,
    body: new TextEncoder().encode(`{"error":1}`),
  }))
  const send = fetchThrough({ askServer }, a)
  const answer = await send(`${a.origin}/api/v1/projects`, get)
  expect(answer).toMatchObject({ ok: false, status: 404 })
  expect(await answer.json()).toEqual({ error: 1 })
  expect(askServer.mock.calls).toEqual([
    [{ server: a.id, method: "GET", path: "/api/v1/projects" }],
  ])
  for (const url of [`${b.origin}/api/v1/projects`, `${a.origin}.evil/x`]) {
    await expect(send(url, get)).rejects.toThrow(NoAnswer)
  }
  expect(askServer).toHaveBeenCalledTimes(1)

  askServer.mockResolvedValue({ problem: "certificate" })
  await expect(send(`${a.origin}/api/v1/projects`, get)).rejects.toMatchObject({
    why: "certificate",
  })
})

test("sends a part of a large file without the rest of it", async () => {
  const askServer = vi.fn<Desktop["askServer"]>(async () => ({
    status: 200,
    body: new Uint8Array(),
  }))
  const put = { ...get, method: "PUT" }
  const body = new Uint8Array(1000).fill(7).subarray(10, 13)
  await fetchThrough({ askServer }, a)(`${a.origin}/x`, { ...put, body })
  const sent = askServer.mock.calls[0]![0].body as Uint8Array
  expect(sent).toEqual(new Uint8Array([7, 7, 7]))
  expect(sent.buffer.byteLength).toBe(3)
})

test("each connection gets only what is for it, until it ends", () => {
  let say!: (said: EventValue<"socketSaid">) => void
  const desktop = {
    openSocket: vi.fn<Desktop["openSocket"]>(async () => {}),
    sendToSocket: vi.fn<Desktop["sendToSocket"]>(async () => {}),
    closeSocket: vi.fn<Desktop["closeSocket"]>(async () => {}),
    onSocketSaid(listener: typeof say) {
      say = listener
      return () => {}
    },
  }
  const socketsOf = socketsThrough(desktop)
  const connect = (server: typeof a) => {
    const Socket = socketsOf(server)
    const url = `${server.origin.replace("http", "ws")}/api/v1/projects/${project}/sync`
    const socket = new Socket(url) as unknown as WebSocket
    const heard: string[] = []
    socket.addEventListener("message", ({ data }: MessageEvent<ArrayBuffer>) =>
      heard.push(new TextDecoder().decode(data))
    )
    socket.addEventListener("close", ({ code }) => heard.push(`closed ${code}`))
    return { socket, heard }
  }
  const [first, second] = [connect(a), connect(b)]
  const numbers = desktop.openSocket.mock.calls.map(([{ socket }]) => socket)
  expect(desktop.openSocket.mock.calls).toEqual([
    [{ socket: numbers[0], server: a.id, project }],
    [{ socket: numbers[1], server: b.id, project }],
  ])

  const data = new TextEncoder().encode("Hello")
  const message = { is: "message", data } as const
  // Nothing comes before the connection is open.
  say({ socket: numbers[0]!, ...message })
  first.socket.send(data)
  expect(desktop.sendToSocket).not.toHaveBeenCalled()
  for (const socket of numbers) say({ socket, is: "open" })
  say({ socket: numbers[1]!, ...message })
  expect([first.heard, second.heard]).toEqual([[], ["Hello"]])
  second.socket.send(data)
  expect(desktop.sendToSocket.mock.calls).toEqual([
    [{ socket: numbers[1], data }],
  ])

  say({ socket: numbers[1]!, is: "closed", code: 4401 })
  say({ socket: numbers[1]!, ...message })
  expect([first.heard, second.heard]).toEqual([[], ["Hello", "closed 4401"]])
  expect(first.socket.readyState).toBe(WebSocket.OPEN)
})

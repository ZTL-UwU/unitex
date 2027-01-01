import { EventEmitter } from "node:events"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { serverIdSchema } from "../project-key.ts"
import { maxBody, maxSocketMessage } from "../servers.ts"
import type { NetRequest } from "./server-answer.ts"
import { askServer, openServerSocket } from "./server-net.ts"

class FakeRequest extends EventEmitter {
  readonly options: Record<string, unknown>
  sent: unknown = null
  isAborted = false
  constructor(options: Record<string, unknown>) {
    super()
    this.options = options
  }
  end(body?: unknown) {
    this.sent = body
  }
  abort() {
    this.isAborted = true
    this.emit("abort")
  }
  /** What comes of the answer is up to the test. */
  answer(statusCode = 200) {
    const response = Object.assign(new EventEmitter(), { statusCode })
    this.emit("response", response)
    return response
  }
}

class FakeSocket {
  static readonly OPEN = 1
  readyState = 0
  sent: unknown[] = []
  isClosed = false
  onopen = () => {}
  onmessage = (_: { data: unknown }) => {}
  onclose = (_: { code: number }) => {}
  readonly url: string
  constructor(url: string) {
    this.url = url
    electron.sockets.push(this)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.isClosed = true
  }
}

const electron = vi.hoisted(() => ({
  requests: [] as FakeRequest[],
  sockets: [] as FakeSocket[],
}))
vi.mock("electron", () => ({
  net: {
    request(options: Record<string, unknown>) {
      const request = new FakeRequest(options)
      electron.requests.push(request)
      return request
    },
    get WebSocket() {
      return FakeSocket
    },
  },
  session: { fromPartition: (name: string) => name },
}))

const server = serverIdSchema.parse(crypto.randomUUID())
const url = "https://a.example/api/v1/projects"
/** Settles with the answer, or with why there is none. */
function ask(
  request: Partial<NetRequest> = {},
  to: typeof server | null = server
) {
  const result = askServer(to, { method: "GET", url, ...request }).catch(
    ({ reason, message, to }) => ({ reason, message, to })
  )
  return { result, request: electron.requests.at(-1)! }
}
/** Sends a byte every ten seconds, for as long as anyone listens. */
async function drip(request: FakeRequest, minutes: number) {
  const response = request.answer()
  for (let i = 0; i < minutes * 6 && !request.isAborted; i++) {
    response.emit("data", Buffer.from("x"))
    await vi.advanceTimersByTimeAsync(10_000)
  }
  return response
}

beforeEach(() => {
  vi.useFakeTimers()
  electron.requests.length = electron.sockets.length = 0
})
afterEach(() => void vi.useRealTimers())

test("sends what our server wants, with the cookies of that server only", async () => {
  const known = ask({ method: "POST", body: "{}" })
  expect(known.request.options).toMatchObject({
    session: `persist:server-${server}`,
    credentials: "include",
    redirect: "manual",
    headers: {
      origin: "https://a.example",
      "content-type": "application/json",
    },
  })
  expect(known.request.sent).toBe("{}")
  const response = known.request.answer(201)
  response.emit("data", Buffer.from("ab"))
  response.emit("data", Buffer.from("c"))
  response.emit("end")
  const body = new TextEncoder().encode("abc")
  expect(await known.result).toEqual({ status: 201, body })
  expect(vi.getTimerCount()).toBe(0)

  const { request } = ask({}, null)
  expect(request.options).toMatchObject({
    session: "server-to-add",
    credentials: "omit",
  })
})

test("a server that sends a little now and then does not hold a request", async () => {
  const { result, request } = ask()
  await drip(request, 20)
  expect(await result).toMatchObject({
    reason: "unreachable",
    message: "Too slow",
  })
  expect(request.isAborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

test("a file may take half an hour, but no longer than it needs", async () => {
  const slow = ask({ isFile: true })
  const response = await drip(slow.request, 30)
  response.emit("end")
  expect(await slow.result).toMatchObject({ status: 200 })
  const endless = ask({ isFile: true })
  await drip(endless.request, 60)
  expect(await endless.result).toMatchObject({ message: "Too slow" })
})

test.each([
  ["a file", maxBody],
  ["a new project", 20 * 1024 * 1024],
])("says nothing for as long as it takes to send %s", async (_, size) => {
  const { result, request } = ask({ method: "PUT", body: new Uint8Array(size) })
  await vi.advanceTimersByTimeAsync((size / maxBody) * 30 * 60_000)
  request.answer(204).emit("end")
  expect(await result).toMatchObject({ status: 204 })
})

test("a slow line has the time for a long list, and for text of any alphabet", async () => {
  // 20 kB/s, for 10 MB.
  const list = ask()
  const response = list.request.answer()
  const second = Buffer.alloc(20_000)
  for (let i = 0; i < 500 && !list.request.isAborted; i++) {
    response.emit("data", second)
    await vi.advanceTimersByTimeAsync(1000)
  }
  response.emit("end")
  const answer = await list.result
  expect("status" in answer ? answer.body.length : answer).toBe(10_000_000)

  // Three bytes for each letter, so ten minutes to send them.
  const text = ask({ method: "POST", body: "文".repeat(4_000_000) })
  await vi.advanceTimersByTimeAsync(600_000)
  text.request.answer().emit("end")
  expect(await text.result).toMatchObject({ status: 200 })
})

test("waits for nothing after a request has ended", async () => {
  const { result, request } = ask({ signal: AbortSignal.timeout(1000) })
  const response = request.answer()
  response.emit("end")
  expect(await result).toMatchObject({ status: 200 })
  // Chromium can still have some of it on the way.
  response.emit("data", Buffer.from("x"))
  request.answer()
  expect(vi.getTimerCount()).toBe(0)
})

test("gives up on a server that is silent", async () => {
  const before = ask()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await before.result).toMatchObject({ message: "Silence" })
  const during = ask({ isFile: true })
  during.request.answer().emit("data", Buffer.from("x"))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await during.result).toMatchObject({ message: "Silence" })
})

test("can wait less for an answer to begin, but not for the rest", async () => {
  const silent = ask({ isFile: true, answerMs: 10_000 })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await silent.result).toMatchObject({ message: "Silence" })
  const slow = ask({ isFile: true, answerMs: 10_000 })
  const response = slow.request.answer()
  await vi.advanceTimersByTimeAsync(59_000)
  response.emit("end")
  expect(await slow.result).toMatchObject({ status: 200 })
})

test("takes a large answer only for a file", async () => {
  const chunk = Buffer.alloc(1024 * 1024)
  /** Only what came of it. Vitest cannot show a difference to 17 MiB. */
  async function receive(chunks: number, isFile = false) {
    const { result, request } = ask({ isFile })
    const response = request.answer()
    for (let i = 0; i < chunks && !request.isAborted; i++) {
      response.emit("data", chunk)
    }
    response.emit("end")
    const answer = await result
    return "status" in answer ? answer.body.length : answer.message
  }
  expect(await receive(17)).toBe("Too large")
  expect(await receive(50, true)).toBe(50 * chunk.length)
  expect(await receive(51, true)).toBe("Too large")
})

test("follows no redirect", async () => {
  const to = "https://b.example/"
  const moved = ask()
  moved.request.emit("redirect", 307, "GET", to)
  expect(await moved.result).toMatchObject({ reason: "moved", to })
  expect(moved.request.isAborted).toBe(true)
  const wanted = ask({ redirect: "answer" })
  wanted.request.emit("redirect", 303, "GET", to)
  expect(await wanted.result).toMatchObject({ status: 303, location: to })
})

test("says why there is no answer, and gives nobody a password", async () => {
  const wrong = ask()
  wrong.request.emit("error", new Error("net::ERR_CERT_DATE_INVALID"))
  expect(await wrong.result).toMatchObject({ reason: "certificate" })
  const away = ask()
  away.request.emit("error", new Error("net::ERR_CONNECTION_REFUSED"))
  expect(await away.result).toMatchObject({ reason: "unreachable" })
  const cancelled = new AbortController()
  const stopped = ask({ signal: cancelled.signal })
  const login = vi.fn()
  stopped.request.emit("login", {}, login)
  expect(login).toHaveBeenCalledWith()
  cancelled.abort()
  expect(await stopped.result).toMatchObject({ message: "Aborted" })
  expect(stopped.request.isAborted).toBe(true)
})

test("a connection ends once, also over a message that is too large", () => {
  const on = { open: vi.fn(), message: vi.fn(), closed: vi.fn() }
  const socket = openServerSocket(server, url, on)
  const its = electron.sockets[0]!
  expect(its.url).toBe("wss://a.example/api/v1/projects")
  const data = new Uint8Array([1])
  socket.send(data)
  expect(its.sent).toEqual([])
  its.readyState = FakeSocket.OPEN
  its.onopen()
  socket.send(data)
  expect(its.sent).toEqual([data])
  its.onmessage({ data: "text" })
  its.onmessage({ data: data.buffer })
  expect(on.message.mock.calls).toEqual([[data]])
  its.onmessage({ data: new ArrayBuffer(maxSocketMessage + 1) })
  its.onclose({ code: 1006 })
  its.onmessage({ data: data.buffer })
  expect(on.closed.mock.calls).toEqual([[1009]])
  expect(its.isClosed).toBe(true)
  expect(on.message).toHaveBeenCalledTimes(1)
})

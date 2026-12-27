import { once } from "node:events"
import { request, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { setImmediate as settle } from "node:timers/promises"

import { serve } from "@hono/node-server"
import { Hono } from "hono"
import { afterEach, expect, test, vi } from "vitest"

import {
  createPackageRoutes,
  limitLog,
  networkOf,
  type Packages,
} from "../src/package-routes.ts"

const path = "/typst-packages/a-1.0.0.tar.gz"
const ok = () => new Response("x")

/** A proxy whose downloads end when the test says so. */
function holdDownloads() {
  const running: ((response: Response) => void)[] = []
  const packages: Packages = ({ signal }) =>
    new Promise((resolve, reject) => {
      running.push(resolve)
      // As the real one does, although its download goes on.
      signal.addEventListener("abort", () => reject(signal.reason as Error))
    })
  const app = createPackageRoutes(packages, (request) =>
    request.headers.get("x-address")!
  )
  app.onError((error) => new Response(String(error), { status: 429 }))
  const get = async (address: string, signal?: AbortSignal) =>
    app.request(path, { headers: { "x-address": address }, signal })
  return { running, get }
}

test("one client can't take all downloads, and leaving frees none", async () => {
  const { running, get } = holdDownloads()
  const leaving = new AbortController()
  // One customer has all addresses of a /64.
  const stranger = Array.from({ length: 103 }, (_, i) =>
    get(`2001:db8::${i.toString(16)}`, leaving.signal)
  )
  expect((await get("2001:db8::ffff")).status).toBe(429)
  expect(running).toHaveLength(3)

  const other = get("2001:db8:0:1::1")
  await settle()
  expect(running).toHaveLength(4)
  running[3]!(ok())
  expect(await (await other).text()).toBe("x")

  // The downloads go on, so new requests can't start more.
  leaving.abort()
  const next = get("2001:db8::1")
  await settle()
  expect(running).toHaveLength(4)
  running[0]!(ok())
  await settle()
  expect(running).toHaveLength(5)
  running[4]!(ok())
  expect(await (await next).text()).toBe("x")
  for (const end of running) end(ok())
  await Promise.all(stranger)
})

test("clients take turns when all places are taken", async () => {
  const { running, get } = holdDownloads()
  const answers: Response[] = []
  // 8 clients with 16 places each, who all want more.
  for (let i = 0; i < 128; i++) {
    const answer = get(`old ${i % 8}`)
    await settle()
    expect(running).toHaveLength(i + 1)
    running[i]!(ok())
    answers.push(await answer)
  }
  for (let i = 0; i < 80; i++) void get(`old ${i % 8}`)
  let isServed = false
  void get("new").then(() => (isServed = true))
  await settle()
  expect(running).toHaveLength(128)

  // One gives back a place at a time, and takes the next.
  for (let i = 0; i < 9 && !isServed; i++) {
    await answers[i]!.text()
    await settle()
    expect(running).toHaveLength(129 + i)
    running[128 + i]!(ok())
    await settle()
  }
  expect(isServed).toBe(true)
})

test("a failure gives back its place, and who has left takes none", async () => {
  const fail = vi.fn<Packages>().mockRejectedValue(new Error("broken"))
  const app = createPackageRoutes(fail, () => "one")
  app.onError(() => new Response(null, { status: 500 }))
  await app.request(path, { signal: AbortSignal.abort() })
  expect(fail).not.toHaveBeenCalled()
  for (let i = 0; i < 4; i++) {
    expect((await app.request(path)).status).toBe(500)
  }
})

test("a client is an IPv4 address or a /64, however it is written", () => {
  for (const [address, network] of [
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["::FFFF:c000:0201", "192.0.2.1"],
    ["0:0:0:0:0:ffff:192.0.2.1", "192.0.2.1"],
    ["2001:db8::1", "2001:db8:0:0"],
    ["2001:0DB8:0:0:ffff::", "2001:db8:0:0"],
    ["2001:0:0:4:5:6:7:8", "2001:0:0:4"],
    ["1:2:3:4:5:6:7:8", "1:2:3:4"],
    ["fe80::1%eth0", "fe80:0:0:0"],
    ["::1", "::1"],
  ] as const) {
    expect(networkOf(address), address).toBe(network)
  }
})

test("whoever guesses names gets few answers", async () => {
  vi.useFakeTimers()
  const { running, get } = holdDownloads()
  for (let i = 0; i < 3; i++) {
    const answer = get("a")
    await settle()
    running[i]!(new Response("Not found", { status: 404 }))
    expect((await answer).status).toBe(404)
  }
  const waiting = get("a")
  await settle()
  expect(running).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(999)
  expect(running).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(running).toHaveLength(4)
  running[3]!(ok())
  await (await waiting).text()
})

test("answers that nobody reads use up only their own client's places", async () => {
  const { running, get } = holdDownloads()
  const answers: Response[] = []
  for (let i = 0; i < 16; i++) {
    const answer = get("a")
    await settle()
    expect(running).toHaveLength(i + 1)
    running[i]!(ok())
    answers.push(await answer)
  }
  const waiting = get("a")
  const other = get("b")
  await settle()
  expect(running).toHaveLength(17)
  running[16]!(ok())
  await (await other).text()

  await answers[0]!.text()
  await answers[1]!.body!.cancel()
  await settle()
  expect(running).toHaveLength(18)
  running[17]!(ok())
  await (await waiting).text()
})

const closing: (() => unknown)[] = []
afterEach(async () => {
  vi.useRealTimers()
  while (closing.length) await closing.pop()!()
})

/** Over a real connection, with a body that notices how it ends. */
async function serveBody(source: {
  pull(controller: ReadableStreamDefaultController<Uint8Array>): void
}) {
  const cancel = vi.fn()
  const packages: Packages = async () =>
    new Response(new ReadableStream({ ...source, cancel }), {
      headers: { "content-length": String(2 ** 30) },
    })
  const app = new Hono().route(
    "/",
    createPackageRoutes(packages, () => "one", { stallMs: 300, totalMs: 5000 })
  )
  const http = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 })
  closing.push(async () => {
    const end = once(http, "close")
    http.close()
    // A test that failed can leave an answer that nobody reads.
    if ("closeAllConnections" in http) http.closeAllConnections()
    await end
  })
  await once(http, "listening")
  const { port } = http.address() as AddressInfo
  const open = async () => {
    const sent = request({ host: "127.0.0.1", port, path }).end()
    const [response] = (await once(sent, "response")) as [IncomingMessage]
    response.on("error", () => {})
    return response
  }
  return { open, cancel }
}
/** `once` would reject, because it also ends with an error. */
const closed = (response: IncomingMessage) =>
  new Promise<void>((resolve) => {
    if (response.closed) resolve()
    else response.once("close", resolve)
  })

test("a browser that leaves or stops reading ends its answer", async () => {
  let pulled: (() => void) | undefined
  const { open, cancel } = await serveBody({
    pull(controller) {
      controller.enqueue(new Uint8Array(2 ** 20))
      pulled?.()
    },
  })
  const left = await open()
  left.destroy()
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))

  // Keep the socket real. Advance the stall clock only after the server has
  // made progress, even when the runner takes a while to drain its buffers.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const slow = await open()
  for (let i = 0; i < 4; i++) {
    const next = new Promise<void>((resolve, reject) => {
      pulled = resolve
      slow.once("close", () => reject(new Error("The answer ended too early")))
    })
    slow.resume()
    await next
    slow.pause()
    await vi.advanceTimersByTimeAsync(150)
    expect(cancel).toHaveBeenCalledTimes(1)
  }
  vi.advanceTimersByTime(300)
  expect(cancel).toHaveBeenCalledTimes(2)
  slow.resume()
  await closed(slow)
  expect(slow.complete).toBe(false)
})

test("an answer that fails in the middle doesn't look complete", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  let parts = 0
  const { open } = await serveBody({
    pull(controller) {
      if (++parts > 20) throw new Error("The file changed")
      controller.enqueue(new Uint8Array(2 ** 16))
    },
  })
  const response = await open()
  response.resume()
  await closed(response)
  expect(response.complete).toBe(false)
  // Visitors could fill the log with these.
  expect(log).not.toHaveBeenCalled()
  log.mockRestore()
})

test("logs a few problems and counts the others", () => {
  vi.useFakeTimers()
  const lines: string[] = []
  const log = limitLog((line) => lines.push(line))
  for (let i = 0; i < 100; i++) log("Could not get it", new Error("down"))
  expect(lines).toHaveLength(5)
  expect(lines[0]).toBe("Could not get it: down")
  vi.advanceTimersByTime(60_000)
  expect(lines[5]).toMatch(/^95 more/)
  log("Could not get it", new Error("down"))
  expect(lines).toHaveLength(7)
})

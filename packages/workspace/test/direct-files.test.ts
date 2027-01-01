import { hashContent } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { createDirectFiles } from "../src/server/direct-files.ts"

const content = new Uint8Array([1, 2, 3])
const url = "/api/v1/projects/p/files/h"
const fetched = vi.fn<typeof fetch>()
let hash: string

/** An answer from where the redirect led. */
const elsewhere = (body: BodyInit | null, status = 200) =>
  Object.defineProperty(new Response(body, { status }), "redirected", {
    value: true,
  })
/** Rejects when it is given up, as `fetch` does. */
const aborted = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_, reject) =>
    signal!.addEventListener("abort", () => reject(signal!.reason as Error))
  )

beforeEach(async () => {
  hash = await hashContent(content)
  vi.stubGlobal("fetch", fetched.mockReset())
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("gets each file directly as long as that works", async () => {
  fetched.mockImplementation(async () => elsewhere(content))
  const get = createDirectFiles()
  for (let i = 1; i <= 2; i++) {
    const response = (await get(url, hash))!
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(content)
    expect(fetched).toHaveBeenCalledTimes(i)
  }
  expect(fetched).toHaveBeenLastCalledWith(
    `${url}?direct=1`,
    expect.objectContaining({ cache: "no-store" })
  )
  expect(vi.getTimerCount()).toBe(0)
})

test.each<[string, () => Promise<Response>]>([
  ["is blocked", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["is refused", async () => elsewhere("", 403)],
  ["brings a damaged file", async () => elsewhere(new Uint8Array([9]))],
])("leaves it to the server for a while if this way %s", async (_, answer) => {
  fetched.mockImplementation(answer)
  const get = createDirectFiles()
  expect(await get(url, hash)).toBeNull()
  expect(await get(url, hash)).toBeNull()
  expect(fetched).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(10 * 60_000)
  await get(url, hash)
  expect(fetched).toHaveBeenCalledTimes(2)
})

test("does not wait long for an address that never answers", async () => {
  fetched.mockImplementation((_, init) => aborted(init?.signal))
  const answer = createDirectFiles()(url, hash)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await answer).toBeNull()
})

test("gives up a download that stands still, and not one that is slow", async () => {
  let send!: ReadableStreamDefaultController<Uint8Array>
  fetched.mockImplementation(async (_, init) =>
    elsewhere(
      new ReadableStream({
        start(controller) {
          send = controller
          aborted(init?.signal).catch((error) => controller.error(error))
        },
      })
    )
  )
  const slow = createDirectFiles()(url, hash)
  for (const byte of content) {
    await vi.advanceTimersByTimeAsync(15_000)
    send.enqueue(new Uint8Array([byte]))
  }
  await vi.advanceTimersByTimeAsync(0)
  send.close()
  expect((await slow)?.ok).toBe(true)

  const still = createDirectFiles()(url, hash)
  await vi.advanceTimersByTimeAsync(1000)
  send.enqueue(new Uint8Array([1]))
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await still).toBeNull()
})

test("passes on what the server itself says, and asks again next time", async () => {
  fetched.mockImplementation(async () => new Response("", { status: 404 }))
  const get = createDirectFiles()
  expect((await get(url, hash))?.status).toBe(404)
  await get(url, hash)
  expect(fetched).toHaveBeenCalledTimes(2)
})

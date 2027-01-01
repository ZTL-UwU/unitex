import { expect, test } from "vitest"

import { ApiError, createClient, type Fetch } from "./client.ts"

const params = {
  project: "0190b6a5-6d5c-7a3e-9b57-0d5a7c1e4f21",
  hash: "a".repeat(64),
}
type Answer = Awaited<ReturnType<Fetch>>
const answer = (status: number, rest: Partial<Answer> = {}): Answer => ({
  ok: status === 200,
  status,
  json: async () => ({ error: { code: "not-found", message: "None" } }),
  arrayBuffer: async () => new Uint8Array([status === 200 ? 1 : 0]).buffer,
  ...rest,
})

/** A client, and which of the two ways it took. */
function clientWith(direct: () => Promise<Answer>, directFiles = true) {
  const ways: string[] = []
  const client = createClient({
    directFiles,
    fetch: async (url, { cache }) => {
      const isDirect = url.endsWith("?direct=1")
      ways.push(isDirect ? "direct" : "server")
      expect(cache).toBe(isDirect ? "no-store" : undefined)
      return isDirect ? direct() : answer(200)
    },
  })
  return { ways, get: () => client.downloadFile({ params }) }
}

test("only asks for a direct way if it was told to", async () => {
  const { ways, get } = clientWith(async () => answer(200), false)
  await get()
  expect(ways).toEqual(["server"])
})

test("gets each file directly as long as that works", async () => {
  const { ways, get } = clientWith(async () =>
    answer(200, { redirected: true })
  )
  expect(await get()).toEqual(new Uint8Array([1]))
  await get()
  expect(ways).toEqual(["direct", "direct"])
})

test.each<[string, () => Promise<Answer>]>([
  ["is blocked", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["is refused there", async () => answer(403, { redirected: true })],
  [
    "breaks off",
    async () =>
      answer(200, {
        redirected: true,
        arrayBuffer: () => Promise.reject(new TypeError("network error")),
      }),
  ],
])("goes through the server if the direct way %s", async (_, direct) => {
  const { ways, get } = clientWith(direct)
  expect(await get()).toEqual(new Uint8Array([1]))
  // And does not try the other one again.
  await get()
  expect(ways).toEqual(["direct", "server", "server"])
})

test("reports what the server itself says, and asks once", async () => {
  const { ways, get } = clientWith(async () => answer(404))
  await expect(get()).rejects.toThrow(ApiError)
  await expect(get()).rejects.toMatchObject({ code: "not-found" })
  expect(ways).toEqual(["direct", "direct"])
})

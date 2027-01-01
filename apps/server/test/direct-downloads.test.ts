import { hashContent } from "@unitex/project-model"
import { afterAll, beforeAll, expect, test, vi } from "vitest"

import { readConfig } from "../src/config.ts"
import { openBlobStore } from "../src/storage.ts"
import { startFakeS3Server, type FakeS3Server } from "./fake-s3.ts"
import {
  MemoryFileStore,
  startServer,
  testConfig,
  type Person,
  type TestServer,
} from "./server.ts"

let s3: FakeS3Server
let server: TestServer
let ann: Person
let eve: Person
const content = new TextEncoder().encode("a figure")
const settings = () => ({
  UNITEX_URL: testConfig.origin,
  UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
  DATABASE_URL: "postgres://localhost/unitex",
  UNITEX_S3_ENDPOINT: s3.url.replace("127.0.0.1", "localhost"),
  UNITEX_S3_BUCKET: "papers",
  UNITEX_S3_PREFIX: "people",
  UNITEX_S3_ACCESS_KEY_ID: s3.accessKeyId,
  UNITEX_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
})

beforeAll(async () => {
  s3 = await startFakeS3Server(["papers"])
  s3.corsOrigin = testConfig.origin
  const store = await openBlobStore({
    ...readConfig(settings()),
    directDownloads: true,
  })
  // The store in memory has no links.
  const blobs = Object.assign(new MemoryFileStore(), {
    links: store.links,
    put: store.put.bind(store),
    has: store.has.bind(store),
    read: store.read.bind(store),
  })
  server = await startServer(
    { directDownloads: true },
    undefined,
    undefined,
    undefined,
    blobs
  )
  ann = await server.person("ann")
  eve = await server.person("eve")
})
afterAll(async () => {
  await server.close()
  await s3.close()
})

async function uploaded() {
  const { id } = await ann.client.createProject({ body: { name: "Paper" } })
  const hash = await hashContent(content)
  await ann.client.uploadFile({ params: { project: id, hash }, body: content })
  return `/api/v1/projects/${id}/files/${hash}`
}

test("a member gets a link that leads to this file for a minute", async () => {
  const path = await uploaded()
  const answer = await ann.fetch(`${path}?direct=1`)
  expect(answer.status).toBe(302)
  expect(answer.headers.get("cache-control")).toBe("no-store")
  const link = new URL(answer.headers.get("location")!)
  expect(link.searchParams.get("X-Amz-Expires")).toBe("60")
  expect(link.href).not.toContain(s3.secretAccessKey)

  // The fake checks the signature by itself.
  const file = await fetch(link, { headers: { origin: testConfig.origin } })
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(content)
  expect(file.headers.get("access-control-allow-origin")).toBe(
    testConfig.origin
  )
  const other = new URL(link)
  other.pathname = other.pathname.replace(/.$/, (c) => (c === "0" ? "1" : "0"))
  expect((await fetch(other)).status).toBe(403)
  expect((await fetch(link, { method: "DELETE" })).status).toBe(403)
  vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] })
  expect((await fetch(link)).status).toBe(403)
  vi.useRealTimers()
})

test("nobody else gets a link", async () => {
  const path = `${await uploaded()}?direct=1`
  expect((await eve.fetch(path)).status).toBe(404)
  expect((await server.browser().fetch(path)).status).toBe(401)
})

test("whoever does not ask for a link gets the file itself", async () => {
  const answer = await ann.fetch(await uploaded())
  expect(answer.status).toBe(200)
  expect(new Uint8Array(await answer.arrayBuffer())).toEqual(content)
})

test("the page may connect to the bucket, and its workers may not", async () => {
  const policyOf = async (path: string) =>
    (await ann.fetch(path)).headers.get("content-security-policy")
  const { origin } = new URL(settings().UNITEX_S3_ENDPOINT)
  expect(await policyOf("/")).toContain(`connect-src 'self' ${origin};`)
  expect(await policyOf("/assets/typst-worker-Ab1.js")).not.toContain(origin)
})

test("says at the start why browsers can't use the bucket", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const config = { ...readConfig(settings()), directDownloads: true }
  await openBlobStore(config)
  expect(warn).not.toHaveBeenCalled()
  s3.corsOrigin = undefined
  await openBlobStore(config)
  s3.corsOrigin = testConfig.origin
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]![0]).toContain(
    `CORS policy has to allow GET from ${testConfig.origin}`
  )
  warn.mockRestore()
})

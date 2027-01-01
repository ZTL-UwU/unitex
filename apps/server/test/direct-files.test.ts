import {
  hashContent,
  type ContentHash,
  type ProjectId,
} from "@unitex/project-model"
import { sendFile } from "@unitex/server-api"
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"

import { readConfig } from "../src/config.ts"
import { cleanUp, openFileStores } from "../src/storage.ts"
import { startFakeS3Server, type FakeS3Server } from "./fake-s3.ts"
import {
  startServer,
  testConfig,
  type Person,
  type TestServer,
} from "./server.ts"

let s3: FakeS3Server
let server: TestServer
let ann: Person
let eve: Person
let project: ProjectId
const content = new TextEncoder().encode("a figure")
const settings = () => ({
  // With https://, it would refuse this bucket.
  UNITEX_URL: "http://127.0.0.1",
  UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
  DATABASE_URL: "postgres://localhost/unitex",
  UNITEX_S3_ENDPOINT: s3.url.replace("127.0.0.1", "localhost"),
  UNITEX_S3_BUCKET: "papers",
  UNITEX_S3_PREFIX: "people",
  UNITEX_S3_ACCESS_KEY_ID: s3.accessKeyId,
  UNITEX_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
})
const config = () => ({
  ...readConfig(settings()),
  origin: testConfig.origin,
})

beforeAll(async () => {
  s3 = await startFakeS3Server(["papers"])
  s3.corsOrigin = testConfig.origin
  const stores = await openFileStores(config())
  server = await startServer(undefined, undefined, undefined, undefined, stores)
  ann = await server.person("ann")
  eve = await server.person("eve")
})
afterAll(async () => {
  await server.close()
  await s3.close()
})
beforeEach(async () => {
  project = (await ann.client.createProject({ body: { name: "Paper" } })).id
})

const stored = () => s3.buckets.get("papers")!
const put = async (link: string, body: Uint8Array<ArrayBuffer>) => {
  const { status } = await fetch(link, { method: "PUT", body })
  if (status !== 200) throw new Error(`Status ${status}`)
}
async function uploaded() {
  const hash = await hashContent(content)
  const params = { project, hash }
  await sendFile(ann.client, { params, body: content }, put)
  return { params, path: `/api/v1/projects/${project}/files/${hash}` }
}
type Params = { project: ProjectId; hash: ContentHash }
async function linkFor({ client }: Person, params: Params, size: number) {
  const answer = await client.beginUpload({ params, body: { size } })
  if (answer.to !== "link") throw new Error(answer.to)
  return answer.link
}
const missing = async (hash: ContentHash) =>
  (
    await ann.client.findMissingFiles({
      params: { project },
      body: { hashes: [hash] },
    })
  ).missing.length > 0

test("a file goes to the bucket and back, and never through the server", async () => {
  const seen = vi.spyOn(server.app, "request")
  const { params, path } = await uploaded()
  expect([...stored().keys()]).toContain(`people/${project}/${params.hash}`)
  const sizes = seen.mock.calls.map(
    ([, init]) => ((init as RequestInit).body as string | undefined)?.length
  )
  // Only how large it is, and that it is there.
  expect(sizes).toEqual(['{"size":8}'.length, undefined])
  seen.mockRestore()

  const answer = await ann.fetch(path)
  expect(answer.status).toBe(302)
  expect(answer.headers.get("cache-control")).toBe("no-store")
  expect(await answer.text()).toBe("")
  const link = new URL(answer.headers.get("location")!)
  expect(link.href).not.toContain(s3.secretAccessKey)
  // The fake checks the signature by itself.
  const file = await fetch(link, { headers: { origin: testConfig.origin } })
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(content)
  expect(file.headers.get("access-control-allow-origin")).toBe(
    testConfig.origin
  )
})

test("a link is for one file, one thing and one minute", async () => {
  const { path } = await uploaded()
  const link = new URL((await ann.fetch(path)).headers.get("location")!)
  const other = new URL(link)
  other.pathname = other.pathname.replace(/.$/, (c) => (c === "0" ? "1" : "0"))
  expect((await fetch(other)).status).toBe(403)
  for (const method of ["PUT", "DELETE"]) {
    expect((await fetch(link, { method })).status).toBe(403)
  }
  vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] })
  expect((await fetch(link)).status).toBe(403)
  vi.useRealTimers()
})

test("an upload has the size that was announced, and counts once it is there", async () => {
  const hash = await hashContent(content)
  const params = { project, hash }
  const link = await linkFor(ann, params, 3)
  await expect(put(link, content)).rejects.toThrow("403")
  await expect(ann.client.finishUpload({ params })).rejects.toMatchObject({
    code: "storage-unavailable",
  })
  expect(await missing(hash)).toBe(true)
  await expect(
    ann.client.beginUpload({ params, body: { size: 51 * 1024 * 1024 } })
  ).rejects.toMatchObject({ code: "too-large" })
  await expect(
    ann.client.uploadFile({ params, body: content })
  ).rejects.toMatchObject({ code: "invalid-request" })

  await put(link, content.slice(0, 3))
  // On its way, so nobody gets it yet, and the clean-up does not wait for it.
  expect(await missing(hash)).toBe(true)
  await ann.client.finishUpload({ params })
  expect(await missing(hash)).toBe(false)
})

test("wrong content in one project never reaches another", async () => {
  const { id } = await eve.client.createProject({ body: { name: "Trap" } })
  const wrong = new TextEncoder().encode("a fake!!")
  const hash = await hashContent(content)
  const link = await linkFor(eve, { project: id, hash }, wrong.length)
  await put(link, wrong)
  await eve.client.finishUpload({ params: { project: id, hash } })

  const { path } = await uploaded()
  const file = await fetch((await ann.fetch(path)).headers.get("location")!)
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(content)
})

test("a file that the project has cannot be replaced", async () => {
  const { params } = await uploaded()
  const answer = await ann.client.beginUpload({ params, body: { size: 8 } })
  expect(answer).toEqual({ to: "stored" })
  // So sending it again sends nothing.
  const send = vi.fn()
  await sendFile(ann.client, { params, body: content }, send)
  expect(send).not.toHaveBeenCalled()
})

test("a link never shows a file as a page", async () => {
  const page = new TextEncoder().encode("<script>alert(1)</script>")
  const params = { project, hash: await hashContent(page) }
  const link = await linkFor(ann, params, page.length)
  const headers = { "content-type": "text/html" }
  await fetch(link, { method: "PUT", body: page, headers })
  await ann.client.finishUpload({ params })
  const answer = await ann.fetch(
    `/api/v1/projects/${project}/files/${params.hash}`
  )
  const file = await fetch(answer.headers.get("location")!)
  expect(file.headers.get("content-type")).toBe("application/octet-stream")
  expect(file.headers.get("content-disposition")).toBe("attachment")
})

test("an empty file arrives too", async () => {
  const body = new Uint8Array()
  const params = { project, hash: await hashContent(body) }
  await sendFile(ann.client, { params, body }, put)
  expect(await missing(params.hash)).toBe(false)
})

test("a project deleted during an upload is gone, and no mistake", async () => {
  const params = { project, hash: await hashContent(content) }
  const sending = sendFile(
    ann.client,
    { params, body: content },
    async (link, body) => {
      await put(link, body)
      await ann.client.deleteProject({ params: { project } })
    }
  )
  await expect(sending).rejects.toMatchObject({ code: "not-found" })
})

test("a file that the clean-up took during its upload can be sent again", async () => {
  const params = { project, hash: await hashContent(content) }
  await expect(
    sendFile(ann.client, { params, body: content }, async (link, body) => {
      await put(link, body)
      await cleanUp(server.db, server.stores, Date.now() + 60_000)
    })
  ).rejects.toMatchObject({ code: "storage-unavailable" })
  await uploaded()
  expect(await missing(params.hash)).toBe(false)
})

test("nobody else gets a link", async () => {
  const { params, path } = await uploaded()
  expect((await eve.fetch(path)).status).toBe(404)
  expect((await server.browser().fetch(path)).status).toBe(401)
  await expect(
    eve.client.beginUpload({ params, body: { size: 1 } })
  ).rejects.toMatchObject({ code: "not-found" })
})

test("the clean-up finds what no project has", async () => {
  const { params } = await uploaded()
  const key = `people/${project}/${params.hash}`
  const unfinished = `people/${project}/${"a".repeat(64)}`
  const foreign = "people/notes.txt"
  for (const name of [unfinished, foreign]) {
    stored().set(name, { bytes: content, lastModified: new Date() })
  }
  await cleanUp(server.db, server.stores, Date.now() + 60_000)
  expect(stored().has(key)).toBe(true)
  expect(stored().has(unfinished)).toBe(false)
  expect(stored().has(foreign)).toBe(true)
  await ann.client.deleteProject({ params: { project } })
  await cleanUp(server.db, server.stores, Date.now() + 60_000)
  expect(stored().has(key)).toBe(false)
})

test("the page may connect to the bucket, and its workers may not", async () => {
  const policyOf = async (path: string) =>
    (await ann.fetch(path)).headers.get("content-security-policy")
  const { origin } = new URL(settings().UNITEX_S3_ENDPOINT)
  expect(await policyOf("/")).toContain(`connect-src 'self' ${origin};`)
  expect(await policyOf("/assets/typst-worker-Ab1.js")).not.toContain(origin)
})

test("does not start if browsers can't use the bucket", async () => {
  s3.corsOrigin = undefined
  await expect(openFileStores(config())).rejects.toThrow(
    `CORS policy has to allow GET and PUT from ${testConfig.origin}`
  )
  // It tries again, so a moment without an answer does not keep it down.
  const opening = openFileStores(config())
  setTimeout(() => (s3.corsOrigin = testConfig.origin), 200)
  await opening
  expect([...stored().keys()].join()).not.toContain("00000000-0000")
})

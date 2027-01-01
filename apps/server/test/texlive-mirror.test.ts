import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { gzipSync } from "node:zlib"

import { expect, test, vi } from "vitest"

import { MAX_BYTES } from "../src/packages/download.ts"
import { createTexliveMirror } from "../src/packages/texlive.ts"
import { checkTexlive } from "../src/storage.ts"
import { startFakeS3Server } from "./fake-s3.ts"
import { startServer } from "./server.ts"

type Mirror = ReturnType<typeof createTexliveMirror>

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

async function fixture() {
  const cacheFolder = await mkdtemp(join(tmpdir(), "mirror-"))
  const files = new Map<string, Buffer>()
  function add(data: Buffer) {
    const id = hash(data)
    files.set(id, data)
    return id
  }
  const ids = ["a", "b", "c"].map((letter) => add(Buffer.alloc(1024, letter)))
  const index = add(
    gzipSync(JSON.stringify(ids.map((id) => [id, 0, [["/" + id, 1024]]])))
  )
  const version = add(
    Buffer.from(
      JSON.stringify({ schema: 1, index, licences: add(Buffer.from("{}")) })
    )
  )
  const requests: string[] = []
  const override = new Map<string, (res: ServerResponse) => void>()
  const upstream = createServer((req, res) => {
    const id = req.url!.slice("/bundle/".length)
    requests.push(id)
    const respond = override.get(id)
    if (respond) respond(res)
    else if (files.has(id)) res.end(files.get(id))
    else res.writeHead(404).end()
  })
  upstream.listen(0, "127.0.0.1")
  await once(upstream, "listening")
  const source = {
    cacheFolder,
    version,
    isDirect: false,
    maxBytes: MAX_BYTES,
    from:
      "http://127.0.0.1:" +
      (upstream.address() as AddressInfo).port +
      "/bundle",
  }
  return {
    source,
    requests,
    override,
    ids,
    files,
    index,
    async close() {
      upstream.close()
      upstream.closeAllConnections()
      await rm(cacheFolder, { recursive: true, force: true })
    },
  }
}

test("parallel clients share one fetch and guesses never go to the source", async ({
  onTestFinished,
}) => {
  const fixtureData = await fixture()
  const { source, ids, requests, files, index } = fixtureData
  onTestFinished(fixtureData.close)
  const server = await startServer({ texliveSource: source })
  onTestFinished(() => server.close())
  const id = ids[0]!
  const path = "/api/v1/texlive/"
  await Promise.all(
    Array.from({ length: 20 }, async () => {
      const answer = await server.browser().fetch(path + id)
      expect(answer.status).toBe(200)
      expect(answer.headers.get("cache-control")).toContain("immutable")
      expect(Buffer.from(await answer.bytes())).toEqual(files.get(id))
    })
  )
  expect((await server.browser().fetch(path + "f".repeat(64))).status).toBe(404)
  const restarted = createTexliveMirror(source)
  const cached = await restarted(id)
  if (cached instanceof Response) throw new Error("Cache miss")
  expect(Buffer.from(await new Response(cached.body).bytes())).toEqual(
    files.get(id)
  )
  expect(requests).toEqual([source.version, index, id])
})

test("failed, redirected, oversized, stalled and corrupt downloads are retried", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { source, override, requests, ids } = data
  const get = createTexliveMirror(source, {
    startMs: 500,
    stallMs: 80,
    totalMs: 1500,
  })
  const id = ids[0]!
  const bad: Array<[number, (res: ServerResponse) => void]> = [
    [429, (res) => res.writeHead(429).end()],
    [
      503,
      (res) => res.writeHead(302, { location: source.from + "/other" }).end(),
    ],
    [
      503,
      (res) => res.writeHead(200, { "content-length": MAX_BYTES + 1 }).end(),
    ],
    [503, (res) => res.write("a")],
    [503, (res) => res.end("wrong")],
    [503, (res) => res.destroy()],
  ]
  for (const [status, respond] of bad) {
    override.set(id, respond)
    const response = await get(id)
    expect(response).toBeInstanceOf(Response)
    expect((response as Response).status).toBe(status)
  }
  override.delete(id)
  const good = await get(id)
  if (good instanceof Response) throw new Error("No retry")
  expect((await new Response(good.body).bytes()).length).toBe(1024)
  expect(requests).not.toContain("other")
  // Bun's `fetch` asks once more itself when the connection breaks.
  const more = process.versions.bun ? 2 : 1
  expect(requests.filter((x) => x === id)).toHaveLength(bad.length + more)
})

test("the least recently used object goes first", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const get = createTexliveMirror({ ...data.source, maxBytes: 3000 })
  for (const i of [0, 1, 0, 2, 0, 1]) {
    const result = await get(data.ids[i]!)
    if (result instanceof Response) throw new Error("Download failed")
    await new Response(result.body).bytes()
    await pause(15)
  }
  expect(data.requests.filter((id) => data.ids.includes(id))).toEqual([
    data.ids[0],
    data.ids[1],
    data.ids[2],
    data.ids[1],
  ])
})

async function read(result: Awaited<ReturnType<Mirror>>) {
  if (result instanceof Response) throw new Error("Not found")
  return Buffer.from(await new Response(result.body).bytes())
}

test("an answer survives when its file is deleted to make room", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { ids, files, source } = data
  const get = createTexliveMirror({ ...source, maxBytes: 3000 })
  await read(await get(ids[0]!))
  const answer = await get(ids[0]!)
  // New files get the time of the last tick, which can be before this one.
  await pause(15)
  for (const id of ids.slice(1)) await read(await get(id))
  const kept = await readdir(source.cacheFolder)
  expect(kept.some((name) => name.includes(ids[0]!))).toBe(false)
  expect(await read(answer)).toEqual(files.get(ids[0]!))

  // Many at once, while each new file makes others go.
  const order = Array.from({ length: 300 }, (_, i) => ids[(i * 7) % 3]!)
  await Promise.all(
    order.map(async (id) =>
      expect(await read(await get(id))).toEqual(files.get(id))
    )
  )
})

test("an object that would fill the cache leaves the others in it", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const get = createTexliveMirror({ ...data.source, maxBytes: 1100 })
  await read(await get(data.ids[0]!))
  const kept = await readdir(data.source.cacheFolder)
  expect(kept.some((name) => name.includes(data.source.version))).toBe(true)
  expect(kept.some((name) => name.includes(data.ids[0]!))).toBe(false)
})

test("files damaged on the disk are fetched again after a start", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { ids, files, source, requests } = data
  const first = createTexliveMirror(source)
  for (const id of ids) await read(await first(id))
  const path = (id: string) =>
    join(source.cacheFolder, "object-" + id + "@1024")
  await writeFile(path(ids[0]!), Buffer.alloc(1024))
  await writeFile(path(ids[1]!), "half")
  requests.length = 0
  const again = createTexliveMirror(source)
  for (const id of ids)
    expect(await read(await again(id))).toEqual(files.get(id))
  expect(requests).toEqual([ids[0], ids[1]])
})

test("browsers learn when to ask again, and never keep an error", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { ids, index, override, source } = data
  const server = await startServer({ texliveSource: source })
  onTestFinished(() => server.close())
  const ask = () => server.browser().fetch("/api/v1/texlive/" + ids[0])
  for (const [status, retryAfter] of [
    [429, "30"],
    [503, "5"],
  ] as const) {
    override.set(index, (res) => res.writeHead(status).end())
    const answer = await ask()
    expect(answer.status).toBe(status)
    expect(answer.headers.get("retry-after")).toBe(retryAfter)
    expect(answer.headers.get("cache-control")).toBe("no-store")
  }
  override.delete(index)
  expect((await ask()).status).toBe(200)
})

test("the server does not start without what it is told to use", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { cacheFolder, version } = data.source
  await expect(
    checkTexlive({ origin: "", texliveFolder: cacheFolder })
  ).rejects.toThrow("UNITEX_TEXLIVE_FOLDER")
  await writeFile(join(cacheFolder, "version"), version + "\n")
  await writeFile(join(cacheFolder, version), "{}")
  await checkTexlive({ origin: "", texliveFolder: cacheFolder })
  for (const text of ["", ".", "../"]) {
    await writeFile(join(cacheFolder, "version"), text + "\n")
    await expect(
      checkTexlive({ origin: "", texliveFolder: cacheFolder })
    ).rejects.toThrow("UNITEX_TEXLIVE_FOLDER")
  }
  const from = {
    endpoint: "http://127.0.0.1:9000",
    bucket: "tex",
    region: "auto",
    accessKeyId: "reader",
    secretAccessKey: "hidden-key",
    forcePathStyle: false,
  }
  await expect(
    checkTexlive({ origin: "", texliveSource: { ...data.source, from } })
  ).rejects.toThrow("UNITEX_TEXLIVE_S3_ENDPOINT")
  const texliveSource = {
    ...data.source,
    cacheFolder: join(cacheFolder, version),
  }
  await expect(checkTexlive({ origin: "", texliveSource })).rejects.toThrow(
    "UNITEX_DATA_FOLDER"
  )
})

test("a private bucket works like a web address, with signed requests", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const s3 = await startFakeS3Server(["tex"])
  onTestFinished(() => s3.close())
  for (const [id, bytes] of data.files) {
    s3.buckets.get("tex")!.set("bundle/" + id, {
      bytes,
      lastModified: new Date(),
    })
  }
  const from = {
    endpoint: s3.url,
    bucket: "tex",
    prefix: "bundle",
    region: s3.region,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  }
  const id = data.ids[0]!
  const denied = await createTexliveMirror({
    ...data.source,
    from: { ...from, secretAccessKey: "wrong" },
  })(id)
  expect((denied as Response).status).toBe(503)

  const get = createTexliveMirror({ ...data.source, from })
  const found = await get(id)
  if (found instanceof Response) throw new Error("Not found")
  expect(Buffer.from(await new Response(found.body).bytes())).toEqual(
    data.files.get(id)
  )
  expect(((await get("f".repeat(64))) as Response).status).toBe(404)
  expect(data.requests).toEqual([])
})

test("with direct links, browsers get and keep the files themselves", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const s3 = await startFakeS3Server(["tex"])
  onTestFinished(() => s3.close())
  for (const [id, bytes] of data.files) {
    const object = { bytes: new Uint8Array(bytes), lastModified: new Date() }
    s3.buckets.get("tex")!.set(`2026/${id}`, object)
  }
  const from = {
    endpoint: s3.url,
    bucket: "tex",
    prefix: "2026",
    region: s3.region,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  }
  const texliveSource = { ...data.source, from, isDirect: true }
  const server = await startServer({ texliveSource })
  onTestFinished(() => server.close())
  const { origin } = server.config
  await expect(checkTexlive({ origin, texliveSource })).rejects.toThrow(
    `CORS policy has to allow GET from ${origin}`
  )
  s3.corsOrigin = origin
  await checkTexlive({ origin, texliveSource })

  const day = 24 * 60 * 60_000
  // Right after the links have changed.
  const start = Math.ceil(Date.now() / (3 * day)) * 3 * day
  onTestFinished(() => void vi.useRealTimers())
  vi.useFakeTimers({ now: start, toFake: ["Date"] })
  const path = `/api/v1/texlive/${data.ids[0]}`
  const ask = async () => {
    const answer = await server.browser().fetch(path)
    expect(answer.status).toBe(302)
    const [, seconds] = /^public, max-age=(\d+)$/.exec(
      answer.headers.get("cache-control")!
    )!
    return { link: answer.headers.get("location")!, seconds: Number(seconds) }
  }
  const first = await ask()
  expect(first.seconds * 1000).toBe(3 * day)
  expect(first.link).not.toContain(s3.secretAccessKey)
  // The same one until then, so that browsers find it in their cache.
  vi.setSystemTime(start + 3 * day - 1000)
  expect(await ask()).toEqual({ link: first.link, seconds: 1 })
  // Whoever kept the answer until the end still has days to follow it.
  vi.setSystemTime(start + 6 * day)
  const file = await fetch(first.link)
  expect(Buffer.from(await file.arrayBuffer())).toEqual(
    data.files.get(data.ids[0]!)
  )
  expect((await ask()).link).not.toBe(first.link)
  vi.setSystemTime(start + 7 * day + 1000)
  expect((await fetch(first.link)).status).toBe(403)

  const policy = async (path: string) =>
    (await server.browser().fetch(path)).headers.get("content-security-policy")
  expect(await policy("/assets/rtex-worker-Ab1.js")).toContain(
    ` ${s3.url}/tex/2026/;`
  )
  expect(await policy("/")).not.toContain(s3.url)
})

test("with direct links, a folder on the web is asked by browsers", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const texliveSource = { ...data.source, isDirect: true }
  const server = await startServer({ texliveSource })
  onTestFinished(() => server.close())
  const answer = await server.browser().fetch(`/api/v1/texlive/${data.ids[0]}`)
  expect(answer.headers.get("location")).toBe(
    `${data.source.from}/${data.ids[0]}`
  )
  expect(data.requests).toEqual([])
})

import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises"
import type * as fs from "node:fs/promises"
import { createServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { BLOCK_SIZE } from "./cache.ts"
import { MAX_BYTES } from "./download.ts"
import { createPackageProxy } from "./index.ts"
import type { PackageProxyOptions } from "./index.ts"

/** Lets a test hold back the disk. */
const disk = vi.hoisted(() => ({
  beforeWrite: (async () => {}) as (path: string) => Promise<void>,
  beforeList: (async () => {}) as (path: string) => Promise<void>,
}))

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await disk.beforeWrite(String(args[0]))
      return actual.writeFile(...args)
    },
    readdir: async (path: string, options: { withFileTypes: true }) => {
      const entries = await actual.readdir(path, options)
      await disk.beforeList(path)
      return entries
    },
  }
})

type Handler = (request: IncomingMessage, response: ServerResponse) => void

const cleanups: Array<() => unknown> = []
const unhandled: unknown[] = []
const onUnhandled = (error: unknown) => unhandled.push(error)

beforeEach(() => {
  unhandled.length = 0
  process.on("unhandledRejection", onUnhandled)
})

afterEach(async () => {
  disk.beforeWrite = disk.beforeList = async () => {}
  while (cleanups.length > 0) await cleanups.pop()!()
  process.off("unhandledRejection", onUnhandled)
  expect(unhandled).toEqual([])
})

/** What upstream does can be exchanged through `handle`. */
async function startUpstream(handle: Handler) {
  const requests: IncomingMessage[] = []
  const upstream = { url: "", requests, handle }
  const server = createServer((request, response) => {
    requests.push(request)
    upstream.handle(request, response)
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  upstream.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return upstream
}

async function makeFolder() {
  const folder = await mkdtemp(join(tmpdir(), "unitex-packages-"))
  cleanups.push(() => rm(folder, { recursive: true, force: true }))
  return folder
}

async function makeProxy(
  { url }: { url: string },
  options: Partial<PackageProxyOptions> = {}
) {
  const proxy = createPackageProxy({
    cacheFolder: options.cacheFolder ?? (await makeFolder()),
    sources: { typstPackages: url, typstFonts: url, texlivePackages: url },
    log: () => {},
    ...options,
  })
  const get = async (path: string, init?: RequestInit) =>
    (await proxy(new Request(`http://localhost${path}`, init)))!
  return {
    proxy,
    get,
    typst: (name: string, init?: RequestInit) =>
      get(`/typst-packages/${name}-1.0.0.tar.gz`, init),
    texlive: (first: number, last: number, init?: RequestInit) =>
      get("/texlive-packages/texlive2026.ttb", {
        ...init,
        headers: { range: `bytes=${first}-${last}` },
      }),
  }
}

const bytesOf = async (response: Response) =>
  Buffer.from(await response.arrayBuffer())

/** Bytes that differ between places and between seeds. */
function pattern(size: number, seed: number) {
  const bytes = Buffer.alloc(size)
  for (let i = 0; i + 4 <= size; i += 4) bytes.writeUInt32LE(i * 8 + seed, i)
  return bytes
}

function gzipLike(size: number) {
  const bytes = pattern(size, 1)
  bytes.set([0x1f, 0x8b])
  return bytes
}

const serveRanges =
  (file: Buffer, headers: Record<string, string> = { etag: '"1"' }): Handler =>
  (request, response) => {
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range!)!
    const start = Number(first)
    if (start >= file.length) {
      // Like the real one, it doesn't say how long the file is.
      response.writeHead(416).end()
      return
    }
    const part = file.subarray(start, Number(last) + 1)
    const end = start + part.length - 1
    response.writeHead(206, {
      "content-length": part.length,
      "content-range": `bytes ${start}-${end}/${file.length}`,
      ...headers,
    })
    response.end(part)
  }

const serve =
  (body: Buffer | string, status = 200): Handler =>
  (_request, response) => {
    response.writeHead(status, { "content-length": body.length })
    response.end(body)
  }

function blocksAskedFor(requests: IncomingMessage[]) {
  return requests.flatMap(({ headers }) => {
    const [first, last] = headers.range!.slice("bytes=".length).split("-")
    const blocks: number[] = []
    for (let at = Number(first); at <= Number(last); at += BLOCK_SIZE) {
      blocks.push(at / BLOCK_SIZE)
    }
    return blocks
  })
}

async function cachedFiles(folder: string) {
  const files = await readdir(folder, { withFileTypes: true, recursive: true })
  return files
    .filter((file) => file.isFile() && file.name !== "version.json")
    .map((file) => join(file.parentPath, file.name))
}

async function cachedBytes(folder: string) {
  let sum = 0
  for (const file of await cachedFiles(folder)) sum += (await stat(file)).size
  return sum
}

test("browsers that leave early do no harm", async () => {
  const file = pattern(2 * BLOCK_SIZE, 1)
  const upstream = await startUpstream(serve(gzipLike(256 * 1024)))
  const { typst, texlive } = await makeProxy(upstream)
  await bytesOf(await typst("big"))

  const openFiles = async () => (await readdir("/proc/self/fd")).length
  const before = await openFiles()
  for (let i = 0; i < 40; i++) {
    const response = await typst("big")
    // Some have read a part, others nothing.
    const reader = response.body!.getReader()
    if (i % 2) await reader.read()
    await reader.cancel()
  }
  await vi.waitFor(async () => {
    expect((await openFiles()) - before).toBeLessThan(10)
  })

  upstream.handle = serveRanges(file)
  await bytesOf(await texlive(0, 9))
  upstream.handle = serve("no", 500)
  // One has left before its download starts, the others while it runs.
  for (const leaveAfter of [0, 1, 5]) {
    const browser = new AbortController()
    const { signal } = browser
    const answers = [
      typst("fails", { signal }),
      texlive(0, BLOCK_SIZE + 9, { signal }),
    ]
    const settled = Promise.allSettled(answers)
    if (leaveAfter) await sleep(leaveAfter)
    browser.abort()
    await settled
    await sleep(30)
  }
  // `afterEach` checks that no rejection was left unhandled.
})

test("refuses wrong answers from upstream", async () => {
  const upstream = await startUpstream(serve(gzipLike(100)))
  const target = `${upstream.url}/target`
  const chunk = gzipLike(2 ** 20)
  const wrong: Record<string, Handler> = {
    redirect: (request, response) => {
      if (request.url === "/target") return serve(chunk)(request, response)
      response.writeHead(302, { location: target }).end()
    },
    silence: () => {},
    stall: (_request, response) => {
      response.writeHead(200, { "content-length": 100 })
      response.write(chunk.subarray(0, 10))
    },
    "a short body": (_request, response) => {
      response.writeHead(200, { "content-length": 100 })
      response.write(chunk.subarray(0, 10), () => response.destroy())
    },
    "an error page with status 200": serve("<html>"),
  }
  const { typst, texlive } = await makeProxy(upstream, {
    timeouts: { startMs: 200, stallMs: 200 },
  })
  for (const [what, handle] of Object.entries(wrong)) {
    upstream.handle = handle
    expect((await typst("wrong")).status, what).toBe(502)
  }
  // It has not kept anything of these.
  upstream.handle = serve(gzipLike(100))
  expect((await typst("wrong")).status).toBe(200)

  // Never quiet for long, so that only the total time can end it.
  const hurried = await makeProxy(upstream, { timeouts: { totalMs: 300 } })
  upstream.handle = (_request, response) => {
    response.writeHead(200)
    const timer = setInterval(() => response.write(chunk.subarray(0, 2)), 20)
    response.on("close", () => clearInterval(timer))
  }
  expect((await hurried.typst("trickle")).status).toBe(502)

  // With the usual timeouts, so that only the length can end it.
  const patient = await makeProxy(upstream)
  upstream.handle = (_request, response) => {
    response.writeHead(200)
    const more = () => {
      while (!response.destroyed && response.write(chunk));
    }
    response.on("drain", more)
    more()
  }
  expect((await patient.typst("endless")).status).toBe(502)

  const range =
    (status: number, contentRange: string, length: number): Handler =>
    (_request, response) => {
      response.writeHead(status, { "content-range": contentRange })
      response.end(chunk.subarray(0, length))
    }
  const wrongRanges: Record<string, Handler> = {
    "200 for a range": range(200, `bytes 0-999/1000`, 1000),
    "another start": range(
      206,
      `bytes 1-${BLOCK_SIZE - 1}/9999999`,
      2 ** 20 - 1
    ),
    "only a part of it": range(206, "bytes 0-999/9999999", 1000),
    "416 for a range inside the file": range(416, "bytes */9999999", 0),
  }
  for (const [what, handle] of Object.entries(wrongRanges)) {
    upstream.handle = handle
    upstream.requests.length = 0
    expect((await texlive(0, 9)).status, what).toBe(502)
    expect(upstream.requests.length, what).toBe(1)
  }
})

test("serves ranges of TeX Live's file and fetches only missing blocks", async () => {
  const file = pattern(4 * BLOCK_SIZE + 1000, 1)
  const upstream = await startUpstream(serveRanges(file))
  const cacheFolder = await makeFolder()
  const { texlive } = await makeProxy(upstream, { cacheFolder })

  await bytesOf(await texlive(0, 9))
  await bytesOf(await texlive(3 * BLOCK_SIZE, 3 * BLOCK_SIZE + 9))
  upstream.requests.length = 0
  const middle = await texlive(100, 3 * BLOCK_SIZE + 200)
  expect(middle.status).toBe(206)
  expect(Object.fromEntries(middle.headers)).toMatchObject({
    "content-range": `bytes 100-${3 * BLOCK_SIZE + 200}/${file.length}`,
    "content-length": String(3 * BLOCK_SIZE + 101),
  })
  expect(
    (await bytesOf(middle)).equals(file.subarray(100, 3 * BLOCK_SIZE + 201))
  ).toBe(true)
  expect(upstream.requests.map(({ headers }) => headers.range)).toEqual([
    `bytes=${BLOCK_SIZE}-${3 * BLOCK_SIZE - 1}`,
  ])

  const start = 4 * BLOCK_SIZE - 5
  const end = await texlive(start, file.length + 500)
  expect(end.headers.get("content-range")).toBe(
    `bytes ${start}-${file.length - 1}/${file.length}`
  )
  expect(await bytesOf(end)).toEqual(file.subarray(start))
  const outside = await texlive(file.length, file.length + 9)
  expect(outside.status).toBe(416)
  expect(outside.headers.get("content-range")).toBe(`bytes */${file.length}`)

  // After a restart all of it is still there, but for one block that was cut.
  const [cut] = (await cachedFiles(cacheFolder)).filter((path) =>
    path.endsWith("/1.blk")
  )
  await truncate(cut!, 10)
  upstream.requests.length = 0
  const restarted = await makeProxy(upstream, { cacheFolder })
  const all = await bytesOf(await restarted.texlive(0, file.length - 1))
  expect(all.equals(file)).toBe(true)
  expect(blocksAskedFor(upstream.requests)).toEqual([1])
})

test("a range with many gaps doesn't start many downloads", async () => {
  const file = pattern(9 * BLOCK_SIZE, 1)
  const upstream = await startUpstream(serveRanges(file))
  const { texlive } = await makeProxy(upstream)
  for (const block of [1, 3, 5, 7]) {
    await bytesOf(await texlive(block * BLOCK_SIZE, block * BLOCK_SIZE + 9))
  }
  upstream.requests.length = 0
  const all = await bytesOf(await texlive(0, file.length - 1))
  expect(all.equals(file)).toBe(true)
  expect(upstream.requests.length).toBeLessThanOrEqual(2)
})

test("simultaneous requests download each block once", async () => {
  const file = pattern(4 * BLOCK_SIZE, 1)
  const upstream = await startUpstream((request, response) => {
    setTimeout(() => serveRanges(file)(request, response), 20)
  })
  const { texlive } = await makeProxy(upstream)
  const ranges = [
    [0, BLOCK_SIZE + 9],
    [0, BLOCK_SIZE + 9],
    [BLOCK_SIZE, 3 * BLOCK_SIZE + 9],
    [2 * BLOCK_SIZE, 4 * BLOCK_SIZE - 1],
  ] as const
  // The first time without a known version, then with one.
  for (const offset of [0, 1]) {
    await Promise.all(
      ranges.slice(offset).map(async ([first, last]) => {
        const body = await bytesOf(await texlive(first, last))
        expect(body.equals(file.subarray(first, last + 1))).toBe(true)
      })
    )
  }
  // How they are grouped depends on which request comes first.
  expect(blocksAskedFor(upstream.requests).toSorted()).toEqual([0, 1, 2, 3])
})

test("a request whose range is outside the file doesn't spoil others", async () => {
  const file = pattern(1000, 1)
  const upstream = await startUpstream(serveRanges(file))
  const { texlive } = await makeProxy(upstream)
  const [outside, inside] = await Promise.all([
    texlive(BLOCK_SIZE, BLOCK_SIZE + 9),
    texlive(0, 9),
  ])
  expect(outside.status).toBe(416)
  expect(await bytesOf(inside)).toEqual(file.subarray(0, 10))
})

test("never mixes two versions of TeX Live's file", async () => {
  const size = 2 * BLOCK_SIZE
  const upstream = await startUpstream(() => {})
  const [first, last] = [BLOCK_SIZE - 32, BLOCK_SIZE + 32]
  const modified = (day: number) => ({
    "last-modified": `Wed, 0${day} Jan 2025 00:00:00 GMT`,
  })
  for (const [oldHeaders, newHeaders] of [
    [{ etag: '"1"' }, { etag: '"2"' }],
    [modified(1), modified(2)],
  ]) {
    const { texlive } = await makeProxy(upstream)
    upstream.handle = serveRanges(pattern(size, 1), oldHeaders)
    await bytesOf(await texlive(0, 9))
    const changed = pattern(size, 2)
    upstream.handle = serveRanges(changed, newHeaders)
    expect(await bytesOf(await texlive(first, last))).toEqual(
      changed.subarray(first, last + 1)
    )
  }

  // It changes after the first run and before this request goes on, which has
  // waited for the first run of another one.
  const { texlive } = await makeProxy(upstream)
  const old = pattern(3 * BLOCK_SIZE, 3)
  upstream.handle = serveRanges(old, { etag: '"3"' })
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  let writing = () => {}
  const written = new Promise<void>((resolve) => (writing = resolve))
  disk.beforeWrite = (path) => {
    if (path.includes("version.json")) return Promise.resolve()
    writing()
    return released
  }
  const starter = texlive(0, 9)
  const waiting = texlive(first, last)
  await written
  const changed = pattern(3 * BLOCK_SIZE, 4)
  upstream.handle = serveRanges(changed, { etag: '"4"' })
  disk.beforeWrite = async () => {}
  const other = texlive(2 * BLOCK_SIZE, 2 * BLOCK_SIZE + 9)
  await sleep(50)
  release()
  await Promise.all([starter, other])
  expect(await bytesOf(await waiting)).toEqual(
    changed.subarray(first, last + 1)
  )
})

test("an answer that is being sent stays with its version", async () => {
  const old = pattern(5 * BLOCK_SIZE, 1)
  const upstream = await startUpstream(serveRanges(old, { etag: '"1"' }))
  const cacheFolder = await makeFolder()
  const { texlive } = await makeProxy(upstream, { cacheFolder })
  const last = 4 * BLOCK_SIZE - 1
  await bytesOf(await texlive(0, last))
  const complete = (await texlive(0, last)).body!.getReader()
  const evicted = (await texlive(0, last)).body!.getReader()
  await Promise.all([complete.read(), evicted.read()])

  // Another request finds out that the file has changed.
  const changed = pattern(5 * BLOCK_SIZE, 2)
  upstream.handle = serveRanges(changed, { etag: '"2"' })
  const start = 4 * BLOCK_SIZE
  expect(await bytesOf(await texlive(start, start + 9))).toEqual(
    changed.subarray(start, start + 10)
  )
  const read = async (reader: typeof complete) => {
    const parts: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(parts)
      parts.push(value)
    }
  }
  const rest = await read(complete)
  expect(rest.equals(old.subarray(BLOCK_SIZE, last + 1))).toBe(true)
  // Without its blocks the other can't go on, and must not end as if complete.
  await rm(join(cacheFolder, "texlive"), { recursive: true })
  await expect(read(evicted)).rejects.toThrow("changed")
})

test("serves a TeX Live file that has grown or shrunk", async () => {
  const upstream = await startUpstream(() => {})
  const small = pattern(1.5 * BLOCK_SIZE, 1)
  const large = pattern(2.5 * BLOCK_SIZE, 2)

  const grown = await makeProxy(upstream)
  upstream.handle = serveRanges(small, { etag: '"small"' })
  await bytesOf(await grown.texlive(0, 9))
  upstream.handle = serveRanges(large, { etag: '"large"' })
  for (let i = 0; i < 2; i++) {
    const body = await bytesOf(await grown.texlive(0, 2 * BLOCK_SIZE - 1))
    expect(body.equals(large.subarray(0, 2 * BLOCK_SIZE))).toBe(true)
  }

  const shrunk = await makeProxy(upstream)
  await bytesOf(await shrunk.texlive(0, 9))
  upstream.handle = serveRanges(small, { etag: '"small"' })
  const outside = await shrunk.texlive(2 * BLOCK_SIZE, 2 * BLOCK_SIZE + 9)
  expect(outside.status).toBe(416)
  expect(await bytesOf(await shrunk.texlive(0, 9))).toEqual(
    small.subarray(0, 10)
  )
})

test("a slow browser gets everything although its blocks are evicted", async () => {
  const file = pattern(4 * BLOCK_SIZE, 1)
  const upstream = await startUpstream(serveRanges(file))
  const cacheFolder = await makeFolder()
  const { texlive } = await makeProxy(upstream, { cacheFolder })
  await bytesOf(await texlive(0, file.length - 1))
  const slow = await texlive(0, file.length - 1)
  await rm(join(cacheFolder, "texlive"), { recursive: true })
  expect((await bytesOf(slow)).equals(file)).toBe(true)
})

test("works with a broken cache", async () => {
  const body = gzipLike(1000)
  const upstream = await startUpstream(serve(body))

  // A folder that can't be written, which it says once.
  const file = join(await makeFolder(), "file")
  await writeFile(file, "")
  const log = vi.fn()
  const readOnly = await makeProxy(upstream, { cacheFolder: file, log })
  const ranges = pattern(2 * BLOCK_SIZE, 1)
  for (let i = 0; i < 2; i++) {
    upstream.handle = serve(body)
    expect(await bytesOf(await readOnly.typst("a"))).toEqual(body)
    upstream.handle = serveRanges(ranges)
    const answer = await bytesOf(await readOnly.texlive(0, ranges.length - 1))
    expect(answer.equals(ranges)).toBe(true)
  }
  expect(log).toHaveBeenCalledOnce()
  upstream.handle = serve(body)

  // A file that was cut.
  const cacheFolder = await makeFolder()
  const { typst } = await makeProxy(upstream, { cacheFolder })
  await bytesOf(await typst("a"))
  await truncate((await cachedFiles(cacheFolder))[0]!, 4)
  expect(await bytesOf(await typst("a"))).toEqual(body)

  // A font with the wrong content, here and upstream.
  const fontFolder = await makeFolder()
  await mkdir(join(fontFolder, "typst-fonts"))
  const font = "typst-fonts/NotoSansCJKsc-Regular.otf"
  await writeFile(join(fontFolder, `${font}@5`), "wrong")
  const { get } = await makeProxy(upstream, { cacheFolder: fontFolder })
  expect((await get(`/${font}`)).status).toBe(502)
})

test("the cache stays under its limit", async () => {
  const upstream = await startUpstream(serve(gzipLike(1000)))
  const cacheFolder = await makeFolder()
  const { typst } = await makeProxy(upstream, {
    cacheFolder,
    maxCacheBytes: 5500,
  })
  for (const name of ["a", "b", "c", "d", "e"]) await bytesOf(await typst(name))
  await Promise.all(["f", "g", "h", "i"].map((name) => typst(name)))
  expect(await cachedBytes(cacheFolder)).toBeLessThanOrEqual(5500)

  // Files are stored after an eviction has listed what there is.
  const isStored = async (name: string) =>
    (await cachedFiles(cacheFolder)).some((path) => path.includes(name))
  const late = ["late-a", "late-b"]
  const answers: Array<Promise<Response>> = []
  disk.beforeList = async (path) => {
    const name = path.endsWith("typst-packages") && late.shift()
    if (!name) return
    answers.push(typst(name))
    await vi.waitFor(async () => expect(await isStored(name)).toBe(true))
  }
  await Promise.all(["j", "k", "l"].map((name) => typst(name)))
  await Promise.all(answers)
  expect(await cachedBytes(cacheFolder)).toBeLessThanOrEqual(5500)
  for (const name of ["m", "n", "o"]) {
    await bytesOf(await typst(name))
    expect(await cachedBytes(cacheFolder)).toBeLessThanOrEqual(5500)
  }

  // Smaller than one answer.
  const tinyFolder = await makeFolder()
  const tiny = await makeProxy(upstream, {
    cacheFolder: tinyFolder,
    maxCacheBytes: 500,
  })
  expect(await bytesOf(await tiny.typst("a"))).toEqual(gzipLike(1000))
  expect(await cachedBytes(tinyFolder)).toBe(0)
})

test("a restarted cache deletes what was used longest ago", async () => {
  const upstream = await startUpstream(serve(gzipLike(1000)))
  const options = { cacheFolder: await makeFolder(), maxCacheBytes: 3500 }
  const before = await makeProxy(upstream, options)
  for (const name of ["oldest", "used", "newest"]) {
    await bytesOf(await before.typst(name))
  }
  const hoursAgo = { oldest: 5, used: 6, newest: 3 }
  for (const path of await cachedFiles(options.cacheFolder)) {
    const name = /(\w+)-1\.0\.0/.exec(path)![1] as keyof typeof hoursAgo
    const time = Date.now() / 1000 - hoursAgo[name] * 3600
    await utimes(path, time, time)
  }
  const after = await makeProxy(upstream, options)
  await bytesOf(await after.typst("used"))
  await sleep(20)
  await bytesOf(await after.typst("another"))
  const names = (await cachedFiles(options.cacheFolder)).map(
    (path) => /(\w+)-1\.0\.0/.exec(path)![1]
  )
  expect(names.toSorted()).toEqual(["another", "newest", "used"])
})

test("remembers a 404, answers 503 when busy, and says little in a 502", async () => {
  const file = pattern(2 * BLOCK_SIZE, 1)
  const upstream = await startUpstream(serveRanges(file))
  const cacheFolder = await makeFolder()
  const { typst, texlive } = await makeProxy(upstream, { cacheFolder })
  await bytesOf(await texlive(0, 9))
  upstream.requests.length = 0
  upstream.handle = serve("", 404)
  for (let i = 0; i < 2; i++) {
    expect((await typst("missing")).status).toBe(404)
    expect((await texlive(BLOCK_SIZE, BLOCK_SIZE + 9)).status).toBe(404)
    // Cached blocks go on working.
    expect(await bytesOf(await texlive(0, 9))).toEqual(file.subarray(0, 10))
  }
  expect(upstream.requests).toHaveLength(2)

  upstream.handle = serve("secret", 500)
  const failed = await typst("fails")
  expect(failed.status).toBe(502)
  expect(await failed.text()).toBe("Not available")

  const held: Array<() => void> = []
  upstream.handle = (request, response) =>
    held.push(() => serve(gzipLike(100))(request, response))
  // 8 run and 32 wait.
  const slow = Array.from({ length: 40 }, (_, i) => typst(`slow-${i}`))
  await vi.waitFor(() => expect(held).toHaveLength(8))
  const busy = await typst("too-many")
  expect(busy.status).toBe(503)
  expect(busy.headers.has("retry-after")).toBe(true)
  upstream.handle = serve(gzipLike(100))
  for (const answer of held) answer()
  for (const { status } of await Promise.all(slow)) expect(status).toBe(200)
})

test("asks upstream only for names and ranges that are allowed", async () => {
  const upstream = await startUpstream(serve(gzipLike(100)))
  const { proxy, get, texlive } = await makeProxy(upstream)
  // The URL itself resolves the dots, so that this is not our path.
  const url = "http://localhost/typst-packages/../x-1.0.0.tar.gz"
  expect(await proxy(new Request(url))).toBeNull()
  for (const path of [
    "/typst-packages/..%2Fx-1.0.0.tar.gz",
    "/typst-packages/%2e%2e%2fx-1.0.0.tar.gz",
    "/typst-packages/%252e%252e%252fx-1.0.0.tar.gz",
    `/typst-packages/${"a".repeat(120)}-1.0.0.tar.gz`,
    "/texlive-packages/texlive2026.ttb",
  ]) {
    expect((await get(path)).status, path).toBe(404)
  }
  expect((await texlive(0, MAX_BYTES)).status).toBe(404)
  const post = await get("/typst-packages/x-1.0.0.tar.gz", { method: "POST" })
  expect(post.status).toBe(405)
  expect(upstream.requests).toHaveLength(0)
})

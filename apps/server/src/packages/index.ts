import { createHash } from "node:crypto"

import {
  BLOCK_SIZE,
  blockKey,
  blockLength,
  createFileCache,
  streamFile,
  versionOf,
} from "./cache.ts"
import type { Log, TexliveVersion } from "./cache.ts"
import { createDownloader, MAX_BYTES, UpstreamError } from "./download.ts"
import type { Timeouts } from "./download.ts"

const MAX_RUN_BLOCKS = MAX_BYTES / BLOCK_SIZE
/** Each takes a file and a megabyte while it is written. */
const BLOCKS_WRITTEN_AT_ONCE = 4
const MAX_NAME_LENGTH = 128
const NOT_FOUND_MS = 5 * 60_000
const MAX_NOT_FOUND = 1_000

const OWN_PATH = /^\/(?:typst-packages|typst-fonts|texlive-packages)\//
const TYPST_PACKAGE =
  /^[a-z0-9]+(?:-[a-z0-9]+)*-\d{1,6}\.\d{1,6}\.\d{1,6}\.tar\.gz$/
const RANGE = /^bytes=(\d{1,12})-(\d{1,12})$/

/** Noto Sans CJK, at the state of this commit. */
const FONT = {
  name: "NotoSansCJKsc-Regular.otf",
  folder:
    "https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/OTF/SimplifiedChinese",
  sha256: "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b",
}

/** TeX Live for Texyon: one file of 1.9 GB, read in small ranges. */
const TEXLIVE = "texlive2026.ttb"

export interface PackageProxyOptions {
  cacheFolder: string
  maxCacheBytes?: number
  /** Folders without a slash at the end. Only for the operator to set. */
  sources?: Partial<typeof defaultSources>
  log?: Log
  /** For tests. */
  timeouts?: Partial<Timeouts>
}

const defaultSources = {
  typstPackages: "https://packages.typst.org/preview",
  typstFonts: FONT.folder,
  texlivePackages: "https://bundles.texyon.org",
}

/** Neighbouring blocks that were downloaded together. */
interface Run {
  /** What the file was at that moment, which may be news. */
  version: TexliveVersion
  /** Those that are not on the disk, usually none. */
  blocks: Map<number, Buffer>
}

/**
 * Fetches packages for the engines in the browser, and keeps them on disk:
 *
 * - `/typst-packages/`: Typst's packages
 * - `/typst-fonts/`: a font for Chinese, Japanese and Korean
 * - `/texlive-packages/`: ranges of TeX Live's file
 *
 * Resolves to null for other paths. Rejects only if `request.signal` is
 * aborted. The caller must read or cancel every body, or a file stays open.
 */
export function createPackageProxy(options: PackageProxyOptions) {
  const {
    cacheFolder,
    maxCacheBytes = 4 * 2 ** 30,
    log = (message, error) => console.warn(message, error),
  } = options
  const sources = { ...defaultSources, ...options.sources }
  const texliveUrl = `${sources.texlivePackages}/${TEXLIVE}`
  const cache = createFileCache(cacheFolder, maxCacheBytes, log)
  const download = createDownloader({
    startMs: 30_000,
    stallMs: 30_000,
    totalMs: 5 * 60_000,
    ...options.timeouts,
  })

  // Running downloads, so that two requests for one thing make one download.
  // Between looking here and adding to it, there must be no `await`.
  const runningFiles = new Map<string, Promise<Buffer<ArrayBuffer>>>()
  /** By block, and the first run under a key of its own. */
  const runningRuns = new Map<string, Promise<Run>>()
  /** Until when a 404 is remembered. */
  const notFound = new Map<string, number>()

  let fontIsVerified = false
  let texliveVersion: TexliveVersion | null = null
  const opened = cache.opened.then((version) => {
    texliveVersion = version
  })

  /** A typing error in a name must not ask upstream on every build. */
  async function downloadUnlessNotFound(
    ...[url, range]: Parameters<typeof download>
  ) {
    if (Date.now() < (notFound.get(url) ?? 0)) {
      throw new UpstreamError(404, "Not found a moment ago")
    }
    try {
      return await download(url, range)
    } catch (error) {
      if (error instanceof UpstreamError && error.status === 404) {
        const [oldest] = notFound.keys()
        if (oldest && notFound.size >= MAX_NOT_FOUND) notFound.delete(oldest)
        notFound.set(url, Date.now() + NOT_FOUND_MS)
      }
      throw error
    }
  }

  // Whole files

  /** `sha256` for the font, whose content is known. */
  async function serveFile(
    key: string,
    url: string,
    sha256: string | undefined,
    request: Request
  ) {
    await opened
    const cached = await cache.findWhole(
      key,
      // Once per process, because it takes a while.
      fontIsVerified ? undefined : sha256
    )
    if (cached) {
      if (sha256) fontIsVerified = true
      return sendFile(cached, request)
    }
    const work =
      runningFiles.get(key) ??
      share(runningFiles, [key], fetchFile(key, url, sha256))
    const data = await unlessAborted(work, request.signal)
    // From the disk if possible, where a slow browser costs no memory.
    const stored = await cache.findWhole(key)
    if (stored) return sendFile(stored, request)
    return new Response(request.method === "HEAD" ? null : data, {
      headers: fileHeaders(data.byteLength),
    })
  }

  function sendFile(file: { path: string; size: number }, request: Request) {
    // Nobody would close the file for a browser that has left already.
    request.signal.throwIfAborted()
    const body = request.method === "HEAD" ? null : streamFile(file.path)
    return new Response(body, { headers: fileHeaders(file.size) })
  }

  async function fetchFile(key: string, url: string, sha256?: string) {
    const { data } = await downloadUnlessNotFound(url)
    // A wrong file, such as an error page with status 200, would be kept.
    const isRight = sha256
      ? createHash("sha256").update(data).digest("hex") === sha256
      : data[0] === 0x1f && data[1] === 0x8b // gzip
    if (!isRight) throw new UpstreamError(502, "Not the expected file")
    await cache.storeWhole(key, data)
    return data
  }

  // TeX Live's file, in blocks

  async function serveTexlive(first: number, last: number, request: Request) {
    await opened
    // Twice, because the file may turn out to have changed upstream.
    for (let attempt = 1; attempt <= 2; attempt++) {
      const known = await learnVersion(first, last, request.signal)
      const { version } = known
      if (first >= version.totalSize) {
        return textResponse(416, "Range not satisfiable", {
          "content-range": `bytes */${version.totalSize}`,
        })
      }
      const end = Math.min(last, version.totalSize - 1)
      const blocks = await collectBlocks(known, first, end, request.signal)
      if (!blocks) continue
      return new Response(
        request.method === "HEAD"
          ? null
          : streamRange(version, first, end, blocks),
        {
          status: 206,
          headers: {
            ...fileHeaders(end - first + 1),
            "content-range": `bytes ${first}-${end}/${version.totalSize}`,
          },
        }
      )
    }
    throw new UpstreamError(502, "TeX Live's file changed twice")
  }

  /**
   * The version comes with the first run of blocks. All requests wait for that
   * one run, and may use its blocks. They belong to the version returned here,
   * which needn't be the newest any more.
   */
  async function learnVersion(
    first: number,
    last: number,
    signal: AbortSignal
  ) {
    const key = "first run"
    const running = runningRuns.get(key)
    if (!running && texliveVersion) {
      return { version: texliveVersion, blocks: new Map<number, Buffer>() }
    }
    return unlessAborted(
      running ?? share(runningRuns, [key], fetchFirstRun(first, last)),
      signal
    )
  }

  async function fetchFirstRun(first: number, last: number) {
    const from = blockAt(first)
    try {
      const to = Math.min(blockAt(last), from + MAX_RUN_BLOCKS - 1)
      return await fetchRun(from, to)
    } catch (error) {
      if (!isOutside(error) || from === 0) throw error
      // Upstream doesn't say how long the file is, but its first block does.
      return fetchRun(0, 0)
    }
  }

  /**
   * Downloads the blocks that aren't in the cache, and resolves to them when
   * the answer can start. Null if the file is no longer that of `known`.
   */
  async function collectBlocks(
    known: Run,
    first: number,
    end: number,
    signal: AbortSignal
  ): Promise<Map<number, Buffer> | null> {
    const { version } = known
    const blocks = new Map<number, Buffer>()
    const runs = new Set<Promise<Run>>()
    const joinRun = (index: number) => {
      const running = runningRuns.get(blockKey(version, index))
      if (running) runs.add(running)
      return running !== undefined
    }

    const [from, to] = [blockAt(first), blockAt(end)]
    const indexes = Array.from({ length: to - from + 1 }, (_, i) => from + i)
    const found = await Promise.all(
      indexes.map((index) => {
        const block = known.blocks.get(index)
        if (block) blocks.set(index, block)
        return block || joinRun(index) || cache.hasBlock(version, index)
      })
    )
    // Others may have started downloads while this looked at the disk.
    const missing = indexes.filter((index, i) => !found[i] && !joinRun(index))
    for (const [start, stop] of groupMissing(missing)) {
      runs.add(startRun(version, start, stop))
    }

    let finished: Run[]
    try {
      finished = await unlessAborted(Promise.all(runs), signal)
    } catch (error) {
      if (!isOutside(error)) throw error
      // The file has shrunk. Its new version isn't known yet.
      if (texliveVersion?.hash === version.hash) texliveVersion = null
      return null
    }
    for (const run of finished) {
      if (run.version.hash !== version.hash) return null
      for (const [index, block] of run.blocks) {
        // Only those of the range: a slow browser keeps them in memory.
        if (index >= from && index <= to) blocks.set(index, block)
      }
    }
    return blocks
  }

  /** Sends block by block. It keeps no file open, however slow the browser. */
  function streamRange(
    version: TexliveVersion,
    first: number,
    end: number,
    blocks: Map<number, Buffer>
  ) {
    let index = blockAt(first)
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const block = blocks.get(index) ?? (await readBlock(version, index))
          blocks.delete(index)
          const offset = index * BLOCK_SIZE
          controller.enqueue(
            block.subarray(Math.max(0, first - offset), end - offset + 1)
          )
          index += 1
          if (index > blockAt(end)) controller.close()
        },
        cancel: () => blocks.clear(),
      },
      // Reads a block only when it is wanted.
      { highWaterMark: 0 }
    )
  }

  /** From the cache, or again from upstream if it was evicted meanwhile. */
  async function readBlock(version: TexliveVersion, index: number) {
    const cached = await cache.readBlock(version, index)
    if (cached) return cached
    const run = await (runningRuns.get(blockKey(version, index)) ??
      startRun(version, index, index))
    const block =
      run.blocks.get(index) ?? (await cache.readBlock(version, index))
    if (!block || run.version.hash !== version.hash) {
      throw new Error("TeX Live's file changed during an answer")
    }
    return block
  }

  function startRun(version: TexliveVersion, from: number, to: number) {
    const keys: string[] = []
    for (let i = from; i <= to; i++) keys.push(blockKey(version, i))
    return share(runningRuns, keys, fetchRun(from, to, version.totalSize))
  }

  async function fetchRun(
    from: number,
    to: number,
    knownSize = Infinity
  ): Promise<Run> {
    const start = from * BLOCK_SIZE
    const end = Math.min((to + 1) * BLOCK_SIZE, knownSize) - 1
    const { data, validator, totalSize } = await downloadUnlessNotFound(
      texliveUrl,
      { start, end }
    )
    const version = versionOf(totalSize, validator)
    if (texliveVersion?.hash !== version.hash) {
      texliveVersion = version
      void cache.writeVersion(version)
    }
    // Only what could not be stored stays in memory, for the requests that
    // wait for it. The others read the disk, however slow their browsers are.
    const blocks = new Map<number, Buffer>()
    const keep = async (index: number) => {
      const offset = (index - from) * BLOCK_SIZE
      const block = data.subarray(offset, offset + BLOCK_SIZE)
      // If the file has grown, what was asked for as its end is only a part.
      if (block.byteLength !== blockLength(version, index)) return
      if (await cache.storeBlock(version, index, block)) return
      // A copy, or one that waits for a slow browser would keep all of `data`.
      blocks.set(index, Buffer.from(block))
    }
    const last = from + Math.ceil(data.byteLength / BLOCK_SIZE) - 1
    for (let index = from; index <= last; index += BLOCKS_WRITTEN_AT_ONCE) {
      const count = Math.min(BLOCKS_WRITTEN_AT_ONCE, last - index + 1)
      await Promise.all(
        Array.from({ length: count }, (_, i) => keep(index + i))
      )
    }
    return { version, blocks }
  }

  // Requests

  /** Nothing of the request goes upstream but a checked name, or numbers. */
  function route(request: Request, path: string) {
    const [, folder, name = "", ...rest] = path.split("/")
    if (rest.length > 0 || name.length > MAX_NAME_LENGTH) return null
    if (folder === "typst-packages" && TYPST_PACKAGE.test(name)) {
      const url = `${sources.typstPackages}/${name}`
      return serveFile(`${folder}/${name}`, url, undefined, request)
    }
    if (folder === "typst-fonts" && name === FONT.name) {
      const url = `${sources.typstFonts}/${name}`
      return serveFile(`${folder}/${name}`, url, FONT.sha256, request)
    }
    if (folder === "texlive-packages" && name === TEXLIVE) {
      const match = RANGE.exec(request.headers.get("range") ?? "")
      const [first, last] = [Number(match?.[1]), Number(match?.[2])]
      if (!(first <= last && last - first < MAX_BYTES)) return null
      return serveTexlive(first, last, request)
    }
    return null
  }

  async function answer(request: Request, path: string) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return textResponse(405, "Method not allowed", { allow: "GET, HEAD" })
    }
    try {
      return (await route(request, path)) ?? textResponse(404, "Not found")
    } catch (error) {
      if (request.signal.aborted) throw error
      const status = error instanceof UpstreamError ? error.status : 502
      if (status === 404) return textResponse(404, "Not found")
      if (status === 503) {
        return textResponse(503, "Busy, try again", { "retry-after": "5" })
      }
      log(`Could not get ${path}`, error)
      return textResponse(502, "Not available")
    }
  }

  return async (request: Request): Promise<Response | null> => {
    const path = new URL(request.url).pathname
    if (!OWN_PATH.test(path)) return null
    const response = await answer(request, path)
    return request.method === "HEAD" ? new Response(null, response) : response
  }
}

const blockAt = (byte: number) => Math.floor(byte / BLOCK_SIZE)

const isOutside = (error: unknown) =>
  error instanceof UpstreamError && error.status === 416

/** First and last of each row of neighbours that fits into one download. */
function groupMissing(indexes: number[]) {
  const groups = groupNeighbours(indexes)
  if (groups.length <= 2) return groups
  // Many gaps are odd, and would let one request start many downloads.
  const [first, last] = [indexes[0]!, indexes.at(-1)!]
  return groupNeighbours(
    Array.from({ length: last - first + 1 }, (_, i) => first + i)
  )
}

function groupNeighbours(indexes: number[]) {
  const groups: Array<[number, number]> = []
  for (const index of indexes) {
    const group = groups.at(-1)
    if (group?.[1] === index - 1 && index - group[0] < MAX_RUN_BLOCKS) {
      group[1] = index
    } else {
      groups.push([index, index])
    }
  }
  return groups
}

/** Lets others find `work` under each of the keys until it's done. */
function share<T>(
  running: Map<string, Promise<T>>,
  keys: string[],
  work: Promise<T>
) {
  for (const key of keys) running.set(key, work)
  const forget = () => {
    for (const key of keys) {
      // Another one may have come in its place.
      if (running.get(key) === work) running.delete(key)
    }
  }
  // It also handles a rejection, or Node ends the process if nobody waits.
  work.then(forget, forget)
  return work
}

/** Stops waiting when the browser leaves. The work itself goes on. */
async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal) {
  // If the signal is aborted already, nobody else handles its rejection.
  work.catch(() => {})
  signal.throwIfAborted()
  let leave = () => {}
  const left = new Promise<never>((_, reject) => {
    leave = () => reject(signal.reason as Error)
  })
  signal.addEventListener("abort", leave)
  try {
    return await Promise.race([work, left])
  } finally {
    signal.removeEventListener("abort", leave)
  }
}

const fileHeaders = (size: number) => ({
  "content-type": "application/octet-stream",
  "x-content-type-options": "nosniff",
  "cache-control": "max-age=31536000, immutable",
  "content-length": String(size),
})

const textResponse = (
  status: number,
  text: string,
  headers?: Record<string, string>
) =>
  new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  })

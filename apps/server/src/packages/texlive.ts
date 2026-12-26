import { createHash } from "node:crypto"
import { gunzipSync } from "node:zlib"

import { createS3Reader } from "../blobs/index.ts"
import type { Config } from "../config.ts"
import { errorResponse } from "../http.ts"
import { limitLog } from "../package-routes.ts"
import { createFileCache, streamFile } from "./cache.ts"
import {
  createDownloader,
  MAX_BYTES,
  UpstreamError,
  type Timeouts,
} from "./download.ts"

type Source = NonNullable<Config["texliveSource"]>

const hashPattern = /^[0-9a-f]{64}$/
const keyOf = (hash: string) => "object-" + hash

/** Only objects named by the pinned release can cost an upstream request. */
export function createTexliveMirror(
  { from, version, cacheFolder, maxBytes }: Source,
  timeouts: Timeouts = { startMs: 30_000, stallMs: 30_000, totalMs: 300_000 }
) {
  const download = createDownloader(timeouts)
  const log = limitLog(console.warn)
  const cache = createFileCache(cacheFolder, maxBytes, log)
  const sign = typeof from === "string" ? null : createS3Reader(from)
  const pending = new Map<string, Promise<Buffer<ArrayBuffer>>>()
  let allowed: Promise<Set<string>> | undefined

  async function fetchObject(hash: string) {
    const { data } = await download(
      sign ? () => sign(hash) : `${from as string}/${hash}`
    )
    if (createHash("sha256").update(data).digest("hex") !== hash) {
      throw new UpstreamError(502, "Wrong object")
    }
    await cache.storeWhole(keyOf(hash), data, true)
    return data
  }

  /** From the disk if possible, where a slow browser costs no memory. */
  async function get(hash: string) {
    if (!hashPattern.test(hash)) throw new Error("Invalid hash")
    await cache.opened
    const kept = await cache.openWhole(keyOf(hash), hash)
    if (kept) return kept
    let work = pending.get(hash)
    if (!work) {
      work = fetchObject(hash).finally(() => pending.delete(hash))
      pending.set(hash, work)
    }
    const data = await work
    return (await cache.openWhole(keyOf(hash), hash)) ?? data
  }

  async function bytes(hash: string) {
    const object = await get(hash)
    if (Buffer.isBuffer(object)) return object
    try {
      return await object.file.readFile()
    } finally {
      await object.file.close()
    }
  }

  async function members() {
    const manifest = JSON.parse((await bytes(version)).toString()) as {
      schema: number
      index: string
      licences: string
    }
    if (manifest.schema !== 1 || !hashPattern.test(manifest.licences))
      throw new Error("Invalid manifest")
    const index = gunzipSync(await bytes(manifest.index), {
      maxOutputLength: MAX_BYTES,
    })
    const hashes = new Set([version, manifest.index, manifest.licences])
    for (const [hash] of JSON.parse(index.toString()) as [
      string,
      ...unknown[],
    ][]) {
      if (!hashPattern.test(hash)) throw new Error("Invalid index")
      hashes.add(hash)
    }
    return hashes
  }

  return async (hash: string) => {
    try {
      if (hash !== version) {
        allowed ??= members().catch((error: unknown) => {
          allowed = undefined
          throw error
        })
        if (!(await allowed).has(hash))
          return errorResponse("not-found", "No such TeX Live object")
      }
      const data = await get(hash)
      return Buffer.isBuffer(data)
        ? { body: data, size: data.length }
        : { body: streamFile(data.file), size: data.size }
    } catch (error) {
      log("TeX Live's files", error)
      if (error instanceof UpstreamError && error.status === 429) {
        return errorResponse(
          "too-many-requests",
          "The TeX Live source is rate limiting downloads",
          30
        )
      }
      return errorResponse(
        "storage-unavailable",
        error instanceof UpstreamError
          ? "The TeX Live source did not return a verified object"
          : "Could not reach the TeX Live source or read its index",
        5
      )
    }
  }
}

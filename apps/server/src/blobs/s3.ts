import http from "node:http"
import https from "node:https"
import { Readable } from "node:stream"

import { AwsClient, AwsV4Signer } from "aws4fetch"

import {
  contentHashSchema,
  projectIdSchema,
  type Bytes,
  type ContentHash,
  type StoredBlob,
} from "@unitex/project-model"

import { streamOf, type FileStore, type FileStores } from "./file-store.ts"
import { hashBytes } from "./hash.ts"

export interface S3BlobStoreOptions {
  endpoint: string
  region: string
  bucket: string
  prefix?: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle?: boolean
}

const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
const MAX_RETRIES = 4
const INITIAL_RETRY_MS = 50
const IDLE_TIMEOUT_MS = 30_000
const BYTES_PER_EXTRA_SECOND = 100_000
/** For what is named after its content. */
export const FOR_EVER = "public, max-age=31536000, immutable"
/** The apps follow a link at once. Only the begin has to be in this time. */
const LINK_SECONDS = 60
const PART_BYTES = 256 * 1024

/** Stores files under `<prefix><project>/<hash>`. */
export function createS3Stores(options: S3BlobStoreOptions): FileStores {
  const bucket = openBucket(options)
  return {
    of: (project) => storeIn(bucket, `${project}/`),
    list: () =>
      bucket.list((name) => {
        const [folder, file, ...rest] = name.split("/")
        const project = projectIdSchema.safeParse(folder).data
        const hash = contentHashSchema.safeParse(file).data
        return project && hash && !rest.length ? { project, hash } : null
      }),
    linksOrigin: bucket.urlOf().origin,
  }
}

/** Stores files under `<prefix><hash>`. */
export const createS3BlobStore = (options: S3BlobStoreOptions): FileStore =>
  storeIn(openBucket(options), "")

/**
 * An S3-compatible bucket, and in it only what begins with the prefix.
 *
 * The access key needs `s3:ListBucket` permission in addition to object
 * permissions: without `s3:ListBucket`, Amazon S3 answers 403 instead of 404
 * for a file that is not there.
 */
function openBucket(options: S3BlobStoreOptions) {
  const { baseUrl, bucket, prefix, forcePathStyle } = validateOptions(options)
  const client = createClient(options)
  /** Without a name, it is the address of the bucket. */
  const urlOf = (name?: string, query?: Record<string, string>) =>
    buildUrl(
      baseUrl,
      bucket,
      forcePathStyle,
      name === undefined ? undefined : prefix + name,
      query
    )

  async function send(
    operation: string,
    method: "GET" | "PUT" | "HEAD" | "DELETE",
    url: URL,
    init?: { body?: Uint8Array; contentSha256?: string; contentType?: string }
  ): Promise<{ response: Response; timer: IdleTimer }> {
    const headers: Record<string, string> = {
      "X-Amz-Content-Sha256": init?.contentSha256 ?? EMPTY_SHA256,
    }
    if (init?.contentType) {
      headers["Content-Type"] = init.contentType
    }

    const requestTimeoutMs = init?.body
      ? IDLE_TIMEOUT_MS +
        Math.ceil(init.body.byteLength / BYTES_PER_EXTRA_SECOND) * 1000
      : IDLE_TIMEOUT_MS

    for (let attempt = 0; ; attempt++) {
      let signed: Request
      try {
        // The body is left out, because its hash is in the headers already.
        signed = await client.sign(url.toString(), {
          method,
          headers,
        })
      } catch {
        throw new Error(`S3 ${operation} failed: request signing failed`)
      }

      const timer = createIdleTimer(requestTimeoutMs)
      let response: Response
      try {
        response = init?.body
          ? await sendBytes(signed, init.body, timer.signal)
          : await fetch(signed, { redirect: "manual", signal: timer.signal })
      } catch (error) {
        timer.clear()
        throw wrapTransferError(operation, error, timer.timedOut())
      }

      if (response.status >= 300 && response.status < 400) {
        timer.clear()
        await response.body?.cancel().catch(() => {})
        throw new Error(
          `S3 ${operation} failed (${response.status}: unexpected redirect)`
        )
      }

      if (
        (response.status === 429 ||
          (response.status >= 500 && response.status < 600)) &&
        attempt < MAX_RETRIES
      ) {
        timer.clear()
        await response.body?.cancel().catch(() => {})
        const delayMs =
          Math.floor(Math.random() * INITIAL_RETRY_MS * 2 ** attempt) +
          INITIAL_RETRY_MS
        await sleep(delayMs)
        continue
      }

      timer.reset(IDLE_TIMEOUT_MS)
      return { response, timer }
    }
  }

  async function assertExists(operation: string): Promise<void> {
    const url = urlOf()
    const { response, timer } = await send(operation, "HEAD", url)
    timer.clear()
    await response.body?.cancel().catch(() => {})
    if (!response.ok) {
      throw new Error(
        `S3 ${operation} failed: bucket check returned status ${response.status}`
      )
    }
  }

  /** `read` says what a file is from the rest of its key, or null. */
  async function* list<T>(
    read: (name: string) => T | null
  ): AsyncGenerator<T & Omit<StoredBlob, "hash">> {
    let continuationToken: string | undefined
    const seenTokens = new Set<string>()

    for (;;) {
      const query: Record<string, string> = { "list-type": "2" }
      if (prefix) query.prefix = prefix
      if (continuationToken) query["continuation-token"] = continuationToken

      const url = urlOf(undefined, query)
      const { response, timer } = await send("list", "GET", url)
      if (!response.ok) {
        throw await s3ResponseError("list", response, timer)
      }

      const xml = await readTextWithIdleTimeout("list", response, timer)
      const page = parseListPage(xml, prefix, read)
      for (const item of page.items) {
        yield item
      }

      if (!page.isTruncated) break
      if (!page.nextContinuationToken) {
        throw new Error(
          "S3 list response was truncated without a continuation token"
        )
      }
      if (seenTokens.has(page.nextContinuationToken)) {
        throw new Error("S3 list response repeated a continuation token")
      }
      seenTokens.add(page.nextContinuationToken)
      continuationToken = page.nextContinuationToken
    }
  }

  return { client, urlOf, send, assertExists, list }
}

/** The files whose keys go on with `folder`, and then only their hash. */
function storeIn(
  bucket: ReturnType<typeof openBucket>,
  folder: string
): FileStore {
  const { client, send } = bucket
  const urlOf = (hash: ContentHash, query?: Record<string, string>) =>
    bucket.urlOf(folder + hash, query)
  const parseName = (name: string) => {
    if (!name.startsWith(folder)) return null
    const hash = contentHashSchema.safeParse(name.slice(folder.length)).data
    return hash ? { hash } : null
  }

  /** Asks for a file. Null if there is none. */
  async function startGet(hash: ContentHash) {
    const url = urlOf(hash)

    const { response, timer } = await send("get", "GET", url)
    if (response.status === 404) {
      const text = await readTextWithIdleTimeout("get", response, timer)
      const code = extractXmlTag(text, "Code")
      if (code === "NoSuchKey") return null
      if (code === "NoSuchBucket") {
        throw new Error("S3 get failed (404: NoSuchBucket)")
      }
      // Some S3-compatible servers omit the XML body on 404. Verify the
      // bucket exists so a wrong bucket is never reported as a missing file.
      await bucket.assertExists("get")
      return null
    }
    if (!response.ok) {
      throw await s3ResponseError("get", response, timer)
    }

    return { response, timer }
  }

  async function sizeOf(rawHash: ContentHash): Promise<number | null> {
    const hash = contentHashSchema.parse(rawHash)
    const { response, timer } = await send("has", "HEAD", urlOf(hash))
    timer.clear()
    await response.body?.cancel().catch(() => {})
    if (response.ok) {
      const contentLength = response.headers.get("content-length")
      if (!response.headers.get("etag")) {
        throw new Error("S3 has failed: response missing ETag header")
      }
      if (!contentLength || !/^\d+$/.test(contentLength.trim())) {
        throw new Error(
          "S3 has failed: response missing valid Content-Length header"
        )
      }
      return Number(contentLength)
    }
    if (response.status === 404) {
      // HEAD has no body, so check the bucket to tell NoSuchKey from NoSuchBucket.
      await bucket.assertExists("has")
      return null
    }
    throw new Error(`S3 has failed (status ${response.status})`)
  }

  /** Whoever uses the link has to send the same `headers`. */
  async function sign(
    method: "GET" | "PUT",
    rawHash: ContentHash,
    {
      headers,
      query,
    }: { headers?: Record<string, string>; query?: Record<string, string> }
  ): Promise<string> {
    const url = urlOf(contentHashSchema.parse(rawHash), {
      ...query,
      "X-Amz-Expires": String(LINK_SECONDS),
    })
    try {
      const signer = new AwsV4Signer({
        ...{ method, url: url.href, headers, service: "s3" },
        accessKeyId: client.accessKeyId,
        secretAccessKey: client.secretAccessKey,
        region: client.region!,
        cache: client.cache,
        signQuery: true,
        // Otherwise it leaves out the length, which limits what arrives.
        allHeaders: true,
      })
      return (await signer.sign()).url.href
    } catch {
      // Whatever went wrong could name the key.
      throw new Error("S3 link failed: request signing failed")
    }
  }

  return {
    async put(content: Uint8Array): Promise<ContentHash> {
      // Not copied, because it can be large and come eight times at once. So
      // the caller must not change it until this is done.
      const bytes = content as Bytes
      const hash = await hashBytes(bytes)
      const url = urlOf(hash)

      const { response, timer } = await send("put", "PUT", url, {
        body: bytes,
        contentSha256: hash,
        contentType: "application/octet-stream",
      })
      if (!response.ok) {
        throw await s3ResponseError("put", response, timer)
      }
      timer.clear()
      await response.body?.cancel().catch(() => {})
      if (!response.headers.get("etag")) {
        throw new Error("S3 put failed: response missing ETag header")
      }
      return hash
    },

    async get(rawHash: ContentHash): Promise<Bytes | null> {
      const hash = contentHashSchema.parse(rawHash)
      const started = await startGet(hash)
      if (!started) return null
      const { response, timer } = started
      const bytes = await readBytesWithIdleTimeout("get", response, timer)
      if ((await hashBytes(bytes)) !== hash) {
        throw new Error(`Stored file ${hash} is damaged`)
      }
      return bytes
    },

    async read(rawHash: ContentHash): Promise<ReadableStream<Bytes> | null> {
      const started = await startGet(contentHashSchema.parse(rawHash))
      if (!started) return null
      const { response, timer } = started
      // Only S3 has to hurry. How fast the parts are taken is not its fault.
      timer.clear()
      const reader = response.body?.getReader()
      return streamOf(
        async () => {
          timer.reset(IDLE_TIMEOUT_MS)
          try {
            const { done, value } = (await reader?.read()) ?? { done: true }
            return done ? null : (value as Bytes)
          } catch (error) {
            throw wrapTransferError("get", error, timer.timedOut())
          } finally {
            timer.clear()
          }
        },
        () => reader?.cancel().catch(() => {})
      )
    },

    links: {
      toRead: (hash) =>
        sign("GET", hash, {
          query: {
            // Whoever sent the file could say that it is a page, and the link
            // would show it.
            "response-content-type": "application/octet-stream",
            "response-content-disposition": "attachment",
          },
        }),
      toWrite: (hash, size) =>
        sign("PUT", hash, { headers: { "content-length": String(size) } }),
      sizeOf,
    },

    has: async (hash) => (await sizeOf(hash)) !== null,

    async delete(rawHash: ContentHash): Promise<void> {
      const hash = contentHashSchema.parse(rawHash)
      const url = urlOf(hash)

      const { response, timer } = await send("delete", "DELETE", url)
      if (response.ok) {
        timer.clear()
        await response.body?.cancel().catch(() => {})
        return
      }
      if (response.status === 404) {
        const text = await readTextWithIdleTimeout("delete", response, timer)
        const code = extractXmlTag(text, "Code")
        if (code === "NoSuchKey") return
        throw new Error(`S3 delete failed (404${code ? `: ${code}` : ""})`)
      }
      throw await s3ResponseError("delete", response, timer)
    },

    list: () => bucket.list(parseName),
  }
}

/**
 * Signs requests for single files, for whoever has limits of their own for the
 * download. The access key only needs to read objects.
 */
export function createS3Reader(options: S3BlobStoreOptions) {
  const { baseUrl, bucket, prefix, forcePathStyle } = validateOptions(options)
  const client = createClient(options)
  return async (hash: string): Promise<Request> => {
    const url = buildUrl(baseUrl, bucket, forcePathStyle, prefix + hash)
    try {
      return await client.sign(url.href, {
        headers: { "X-Amz-Content-Sha256": EMPTY_SHA256 },
      })
    } catch {
      // Whatever went wrong could name the key.
      throw new Error("S3 get failed: request signing failed")
    }
  }
}

/** All links to a file are the same for so long, so that browsers keep it. */
const STEADY_MS = 3 * 24 * 60 * 60_000
/** The longest that S3 allows. */
const STEADY_LINK_SECONDS = 7 * 24 * 60 * 60

/**
 * Makes links to files that anyone may read and that never change. They work
 * for days, and at least four more when they are handed out.
 */
export function createSteadyLinks(options: S3BlobStoreOptions) {
  const { baseUrl, bucket, prefix, forcePathStyle } = validateOptions(options)
  const client = createClient(options)
  const urlOf = (name: string) =>
    buildUrl(baseUrl, bucket, forcePathStyle, prefix + name, {
      "X-Amz-Expires": String(STEADY_LINK_SECONDS),
      "response-cache-control": FOR_EVER,
    })
  return {
    /** What all of them begin with. */
    base: urlOf(".").href.replace(/\.?\?.*$/, ""),
    async to(hash: string) {
      const since = Math.floor(Date.now() / STEADY_MS) * STEADY_MS
      const signed = await client
        .sign(urlOf(hash).href, {
          aws: {
            signQuery: true,
            datetime: new Date(since).toISOString().replace(/[-:]|\.\d+/g, ""),
          },
        })
        .catch(() => {
          // Whatever went wrong could name the key.
          throw new Error("S3 link failed: request signing failed")
        })
      const seconds = Math.ceil((since + STEADY_MS - Date.now()) / 1000)
      return { url: signed.url, seconds }
    },
  }
}

const createClient = (options: S3BlobStoreOptions) =>
  new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: "s3",
    retries: 0,
  })

/**
 * What `fetch` does, but without its three copies of the body. Eight uploads of
 * 50 MiB at once would need 1.2 GB for these. In parts, because Bun always
 * copies what it is given, and Node does for HTTPS.
 */
async function sendBytes(
  { url, method, headers }: Request,
  body: Uint8Array,
  signal: AbortSignal
): Promise<Response> {
  const request = (url.startsWith("https:") ? https : http).request(url, {
    method,
    headers: {
      ...Object.fromEntries(headers),
      "content-length": body.byteLength,
    },
    signal,
  })
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      // Stays, because the connection may also fail after the answer.
      request.on("error", reject).on("response", resolve)
      let sent = 0
      const sendMore = () => {
        while (sent < body.byteLength) {
          const part = body.subarray(sent, (sent += PART_BYTES))
          if (!request.write(part)) return void request.once("drain", sendMore)
        }
        request.end()
      }
      sendMore()
    }
  )
  // An answer that refuses the file can come before all of it is sent.
  response.once("end", () => {
    if (!request.writableEnded) request.destroy()
  })
  const status = response.statusCode!
  const hasBody = status !== 204 && status !== 304
  if (!hasBody) response.resume()
  return new Response(
    hasBody ? (Readable.toWeb(response) as ReadableStream<Uint8Array>) : null,
    { status, headers: response.headers as Record<string, string> }
  )
}

function validateOptions(options: S3BlobStoreOptions): {
  baseUrl: URL
  bucket: string
  prefix: string
  forcePathStyle: boolean
} {
  if (!options.accessKeyId || /\s/.test(options.accessKeyId)) {
    throw new Error("Invalid S3 accessKeyId")
  }
  if (!options.secretAccessKey || /\s/.test(options.secretAccessKey)) {
    throw new Error("Invalid S3 secretAccessKey")
  }
  if (!options.region || /\s/.test(options.region)) {
    throw new Error("Invalid S3 region")
  }
  if (!options.bucket || /[\s/]/.test(options.bucket)) {
    throw new Error("Invalid S3 bucket")
  }

  let baseUrl: URL
  try {
    baseUrl = new URL(options.endpoint)
  } catch {
    throw new Error("Invalid S3 endpoint URL")
  }
  if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
    throw new Error("S3 endpoint must use http: or https:")
  }
  if (baseUrl.username !== "" || baseUrl.password !== "") {
    throw new Error("S3 endpoint must not contain credentials")
  }

  const prefix = normalizePrefix(options.prefix)
  const forcePathStyle = options.forcePathStyle ?? true

  if (!forcePathStyle) {
    const testUrl = new URL(baseUrl.toString())
    const expectedHost = `${options.bucket.toLowerCase()}.${baseUrl.hostname}`
    testUrl.hostname = `${options.bucket}.${baseUrl.hostname}`
    if (testUrl.hostname !== expectedHost) {
      throw new Error(
        "Cannot build a virtual-host S3 address for this endpoint and bucket"
      )
    }
  }

  return { baseUrl, bucket: options.bucket, prefix, forcePathStyle }
}

function normalizePrefix(prefix: string | undefined): string {
  if (!prefix) return ""
  const trimmed = prefix.replace(/^\/+/, "").replace(/\/+$/, "")
  if (!trimmed) return ""
  const segments = trimmed.split("/")
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("S3 prefix must not contain . or .. segments")
  }
  return `${trimmed}/`
}

function buildUrl(
  base: URL,
  bucket: string,
  forcePathStyle: boolean,
  key?: string,
  query?: Record<string, string>
): URL {
  const url = new URL(base.toString())
  const basePath = url.pathname.replace(/\/+$/, "")
  const encodedKey = key
    ? key
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/")
    : ""

  if (forcePathStyle) {
    const encodedBucket = encodeURIComponent(bucket)
    url.pathname = encodedKey
      ? `${basePath}/${encodedBucket}/${encodedKey}`
      : `${basePath}/${encodedBucket}`
  } else {
    url.hostname = `${bucket}.${url.hostname}`
    url.pathname = encodedKey ? `${basePath}/${encodedKey}` : `${basePath}/`
  }

  if (query) {
    const pairs = Object.entries(query).map(
      ([name, value]) =>
        `${encodeURIComponent(name)}=${encodeURIComponent(value)}`
    )
    url.search = pairs.length > 0 ? `?${pairs.join("&")}` : ""
  } else {
    url.search = ""
  }
  return url
}

interface IdleTimer {
  readonly signal: AbortSignal
  reset(ms: number): void
  clear(): void
  timedOut(): boolean
}

function createIdleTimer(initialMs: number): IdleTimer {
  const controller = new AbortController()
  let expired = false
  let handle: ReturnType<typeof setTimeout> | undefined

  const arm = (ms: number) => {
    if (handle !== undefined) clearTimeout(handle)
    handle = setTimeout(() => {
      expired = true
      controller.abort(new Error("request timed out"))
    }, ms)
  }

  arm(initialMs)

  return {
    signal: controller.signal,
    reset: arm,
    clear() {
      if (handle !== undefined) {
        clearTimeout(handle)
        handle = undefined
      }
    },
    timedOut: () => expired,
  }
}

function wrapTransferError(
  operation: string,
  error: unknown,
  timedOut: boolean
): Error {
  const isTimeout =
    timedOut || (error instanceof Error && error.name === "TimeoutError")
  return new Error(
    `S3 ${operation} failed: ${isTimeout ? "request timed out" : "network error"}`,
    { cause: error }
  )
}

async function readBytesWithIdleTimeout(
  operation: string,
  response: Response,
  timer: IdleTimer
): Promise<Bytes> {
  if (!response.body) {
    timer.clear()
    return new Uint8Array(0)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      timer.reset(IDLE_TIMEOUT_MS)
      chunks.push(value)
      total += value.byteLength
    }
  } catch (error) {
    throw wrapTransferError(operation, error, timer.timedOut())
  } finally {
    timer.clear()
    reader.releaseLock()
  }

  const out: Bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function readTextWithIdleTimeout(
  operation: string,
  response: Response,
  timer: IdleTimer
): Promise<string> {
  const bytes = await readBytesWithIdleTimeout(operation, response, timer)
  return new TextDecoder().decode(bytes)
}

async function s3ResponseError(
  operation: string,
  response: Response,
  timer: IdleTimer
): Promise<Error> {
  let code: string | undefined
  try {
    const text = await readTextWithIdleTimeout(operation, response, timer)
    code = extractXmlTag(text, "Code")
  } catch {
    timer.clear()
  }
  return new Error(
    `S3 ${operation} failed (${response.status}${code ? `: ${code}` : ""})`
  )
}

interface ListPage<T> {
  items: T[]
  isTruncated: boolean
  nextContinuationToken?: string
}

function parseListPage<T>(
  xml: string,
  prefix: string,
  read: (name: string) => T | null
): ListPage<T & Omit<StoredBlob, "hash">> {
  if (
    !/<ListBucketResult(?:\s|>)/.test(xml) ||
    !xml.includes("</ListBucketResult>")
  ) {
    throw new Error("S3 list response is not a valid ListBucketResult")
  }

  const truncatedText = extractXmlTag(xml, "IsTruncated")
  if (truncatedText !== "true" && truncatedText !== "false") {
    throw new Error("S3 list response missing valid IsTruncated element")
  }

  const items: (T & Omit<StoredBlob, "hash">)[] = []
  const contentsPattern = /<Contents>([\s\S]*?)<\/Contents>/g
  let match: RegExpExecArray | null
  while ((match = contentsPattern.exec(xml)) !== null) {
    const block = match[1]!
    const key = extractXmlTag(block, "Key")
    if (key == null || !key.startsWith(prefix)) continue

    const name = key.slice(prefix.length)
    const file = read(name)
    if (!file) continue

    const sizeText = extractXmlTag(block, "Size")
    const lastModified = extractXmlTag(block, "LastModified")
    if (sizeText == null || !/^\d+$/.test(sizeText.trim())) {
      throw new Error(`S3 list entry for ${name} has invalid Size`)
    }
    const size = Number(sizeText)
    if (!Number.isSafeInteger(size)) {
      throw new Error(`S3 list entry for ${name} has invalid Size`)
    }

    const storedAt =
      lastModified != null ? Date.parse(lastModified) : Number.NaN
    if (!Number.isFinite(storedAt)) {
      throw new Error(`S3 list entry for ${name} has invalid LastModified`)
    }

    items.push({ ...file, size, storedAt })
  }

  const nextContinuationToken = extractXmlTag(xml, "NextContinuationToken")
  return {
    items,
    isTruncated: truncatedText === "true",
    nextContinuationToken: nextContinuationToken || undefined,
  }
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? decodeXmlEntities(match[1]!) : undefined
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (entity, name: string) => {
      switch (name) {
        case "amp":
          return "&"
        case "lt":
          return "<"
        case "gt":
          return ">"
        case "quot":
          return '"'
        case "apos":
          return "'"
        default:
          if (name.startsWith("#x")) {
            return String.fromCodePoint(Number.parseInt(name.slice(2), 16))
          }
          if (name.startsWith("#")) {
            return String.fromCodePoint(Number.parseInt(name.slice(1), 10))
          }
          return entity
      }
    }
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

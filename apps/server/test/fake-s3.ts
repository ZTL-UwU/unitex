import { createHash, createHmac } from "node:crypto"
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"

export interface FakeS3Object {
  bytes: Uint8Array
  lastModified: Date
  contentType?: string
}

export interface FakeS3Server {
  readonly url: string
  readonly buckets: Map<string, Map<string, FakeS3Object>>
  failNext: number[]
  denyAccess: boolean
  /** The page that its CORS policy allows. */
  corsOrigin?: string
  pageSize: number
  requestCount: number
  /** Optional raw override for the next request. */
  nextHandler?: (
    req: IncomingMessage,
    res: ServerResponse,
    body: Buffer
  ) => void
  /** Expected region and credentials for SigV4 verification. */
  region: string
  accessKeyId: string
  secretAccessKey: string
  close(): Promise<void>
}

export async function startFakeS3Server(
  initialBuckets: string[] = ["test-bucket"],
  credentials: {
    region?: string
    accessKeyId?: string
    secretAccessKey?: string
  } = {}
): Promise<FakeS3Server> {
  const buckets = new Map<string, Map<string, FakeS3Object>>()
  for (const name of initialBuckets) {
    buckets.set(name, new Map())
  }

  const state = {
    failNext: [] as number[],
    denyAccess: false,
    corsOrigin: undefined as string | undefined,
    pageSize: 2,
    requestCount: 0,
    nextHandler: undefined as FakeS3Server["nextHandler"],
    region: credentials.region ?? "us-east-1",
    accessKeyId: credentials.accessKeyId ?? "FAKE-TEST-ACCESS-KEY",
    secretAccessKey:
      credentials.secretAccessKey ?? "FAKE-TEST-SECRET-KEY-DO-NOT-LEAK",
  }

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res, buckets, state)
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    buckets,
    get failNext() {
      return state.failNext
    },
    set failNext(value) {
      state.failNext = value
    },
    get denyAccess() {
      return state.denyAccess
    },
    set denyAccess(value) {
      state.denyAccess = value
    },
    get corsOrigin() {
      return state.corsOrigin
    },
    set corsOrigin(value) {
      state.corsOrigin = value
    },
    get pageSize() {
      return state.pageSize
    },
    set pageSize(value) {
      state.pageSize = value
    },
    get requestCount() {
      return state.requestCount
    },
    set requestCount(value) {
      state.requestCount = value
    },
    get nextHandler() {
      return state.nextHandler
    },
    set nextHandler(value) {
      state.nextHandler = value
    },
    get region() {
      return state.region
    },
    set region(value) {
      state.region = value
    },
    get accessKeyId() {
      return state.accessKeyId
    },
    set accessKeyId(value) {
      state.accessKeyId = value
    },
    get secretAccessKey() {
      return state.secretAccessKey
    },
    set secretAccessKey(value) {
      state.secretAccessKey = value
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      })
    },
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  buckets: Map<string, Map<string, FakeS3Object>>,
  state: {
    failNext: number[]
    denyAccess: boolean
    corsOrigin?: string
    pageSize: number
    requestCount: number
    nextHandler?: FakeS3Server["nextHandler"]
    region: string
    accessKeyId: string
    secretAccessKey: string
  }
): Promise<void> {
  state.requestCount++

  const body = await readBody(req)

  const override = state.nextHandler
  if (override) {
    state.nextHandler = undefined
    override(req, res, body)
    return
  }

  if (state.corsOrigin && req.headers.origin === state.corsOrigin) {
    res.setHeader("Access-Control-Allow-Origin", state.corsOrigin)
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, PUT")
      return void res.writeHead(200).end()
    }
  }
  const sigError = req.url?.includes("X-Amz-Signature=")
    ? verifyLink(req, state)
    : verifySigV4(req, body, state)
  if (sigError) {
    sendXmlError(res, sigError.status, sigError.code, sigError.message)
    return
  }

  if (state.denyAccess) {
    sendXmlError(res, 403, "AccessDenied", "Access Denied")
    return
  }

  const forcedFailure = state.failNext.shift()
  if (forcedFailure != null) {
    const code = forcedFailure === 429 ? "SlowDown" : "InternalError"
    sendXmlError(res, forcedFailure, code, "Injected failure")
    return
  }

  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const segments = url.pathname.replace(/^\/+/, "").split("/")
  const bucketName = decodeURIComponent(segments[0] ?? "")
  const key = segments
    .slice(1)
    .map((segment) => decodeURIComponent(segment))
    .join("/")

  const bucket = buckets.get(bucketName)
  if (!bucket) {
    if (req.method === "HEAD") {
      res.writeHead(404).end()
    } else {
      sendXmlError(
        res,
        404,
        "NoSuchBucket",
        "The specified bucket does not exist"
      )
    }
    return
  }

  if (!key) {
    if (req.method === "HEAD") {
      res.writeHead(200).end()
      return
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      handleListObjectsV2(url, bucketName, bucket, state.pageSize, res)
      return
    }
    sendXmlError(res, 400, "InvalidRequest", "Unsupported bucket operation")
    return
  }

  switch (req.method) {
    case "PUT": {
      const bytes = new Uint8Array(body)
      bucket.set(key, {
        bytes,
        lastModified: new Date(),
        contentType: req.headers["content-type"],
      })
      const etag = `"${md5Hex(bytes)}"`
      res.writeHead(200, { ETag: etag }).end()
      return
    }
    case "GET": {
      const object = bucket.get(key)
      if (!object) {
        sendXmlError(res, 404, "NoSuchKey", "The specified key does not exist")
        return
      }
      const disposition = url.searchParams.get("response-content-disposition")
      if (disposition) res.setHeader("Content-Disposition", disposition)
      res.writeHead(200, {
        "Content-Type":
          url.searchParams.get("response-content-type") ??
          object.contentType ??
          "application/octet-stream",
        "Content-Length": String(object.bytes.byteLength),
        ETag: `"${md5Hex(object.bytes)}"`,
      })
      res.end(Buffer.from(object.bytes))
      return
    }
    case "HEAD": {
      const object = bucket.get(key)
      if (!object) {
        res.writeHead(404).end()
        return
      }
      res
        .writeHead(200, {
          "Content-Length": String(object.bytes.byteLength),
          ETag: `"${md5Hex(object.bytes)}"`,
        })
        .end()
      return
    }
    case "DELETE": {
      bucket.delete(key)
      res.writeHead(204).end()
      return
    }
    default:
      sendXmlError(res, 405, "MethodNotAllowed", "Method not allowed")
  }
}

function verifySigV4(
  req: IncomingMessage,
  body: Buffer,
  expected: { region: string; accessKeyId: string; secretAccessKey: string }
): { status: number; code: string; message: string } | null {
  const auth = req.headers.authorization
  const amzDate = headerValue(req, "x-amz-date")
  const payloadHashHeader = headerValue(req, "x-amz-content-sha256")
  if (!auth || !amzDate || !payloadHashHeader) {
    return {
      status: 403,
      code: "AccessDenied",
      message: "Missing SigV4 headers",
    }
  }

  const parsed =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      auth
    )
  if (!parsed) {
    return {
      status: 403,
      code: "AuthorizationHeaderMalformed",
      message: "Malformed Authorization header",
    }
  }

  const [, accessKey, dateStamp, region, service, signedHeadersStr, signature] =
    parsed
  if (accessKey !== expected.accessKeyId) {
    return {
      status: 403,
      code: "InvalidAccessKeyId",
      message: "Unknown access key",
    }
  }
  if (region !== expected.region || service !== "s3") {
    return {
      status: 403,
      code: "AuthorizationHeaderMalformed",
      message: "Wrong region or service",
    }
  }

  const actualPayloadHash = sha256Hex(body)
  if (
    payloadHashHeader !== "UNSIGNED-PAYLOAD" &&
    payloadHashHeader !== actualPayloadHash
  ) {
    return {
      status: 400,
      code: "XAmzContentSHA256Mismatch",
      message: "Payload SHA-256 mismatch",
    }
  }

  const rawUrl = req.url ?? "/"
  const queryIndex = rawUrl.indexOf("?")
  const rawPath = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex)
  const rawQuery = queryIndex === -1 ? "" : rawUrl.slice(queryIndex + 1)

  // S3 requires RFC-3986 percent-encoding (%20), not form '+' encoding.
  const canonicalQuery = rawQuery
    ? rawQuery
        .split("&")
        .filter(Boolean)
        .map((pair) => {
          const eq = pair.indexOf("=")
          const k = eq === -1 ? pair : pair.slice(0, eq)
          const v = eq === -1 ? "" : pair.slice(eq + 1)
          return [k, v] as const
        })
        .sort(([k1, v1], [k2, v2]) =>
          k1 < k2 ? -1 : k1 > k2 ? 1 : v1 < v2 ? -1 : v1 > v2 ? 1 : 0
        )
        .map(([k, v]) => `${k}=${v}`)
        .join("&")
    : ""

  const signedHeaders = signedHeadersStr!.split(";")
  const canonicalHeaders = signedHeaders
    .map(
      (name) =>
        `${name}:${(headerValue(req, name) ?? "").trim().replace(/\s+/g, " ")}\n`
    )
    .join("")

  const canonicalRequest = [
    (req.method ?? "GET").toUpperCase(),
    rawPath,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    payloadHashHeader,
  ].join("\n")

  const scope = `${dateStamp}/${region}/${service}/aws4_request`
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n")

  const kDate = hmac(`AWS4${expected.secretAccessKey}`, dateStamp!)
  const kRegion = hmac(kDate, region!)
  const kService = hmac(kRegion, service!)
  const kSigning = hmac(kService, "aws4_request")
  const expectedSignature = hmac(kSigning, stringToSign).toString("hex")

  if (signature !== expectedSignature) {
    return {
      status: 403,
      code: "SignatureDoesNotMatch",
      message: "Request signature did not match",
    }
  }

  return null
}

/** A link that carries its signature. */
function verifyLink(
  req: IncomingMessage,
  expected: { region: string; accessKeyId: string; secretAccessKey: string }
): { status: number; code: string; message: string } | null {
  const refuse = (code: string) => ({ status: 403, code, message: code })
  const url = new URL(req.url!, "http://127.0.0.1")
  const get = (name: string) => url.searchParams.get(name) ?? ""
  const date = get("X-Amz-Date")
  const at = Date.parse(
    date.replace(/^(....)(..)(..T..)(..)(..Z)$/, "$1-$2-$3:$4:$5")
  )
  if (!(Date.now() < at + Number(get("X-Amz-Expires")) * 1000)) {
    return refuse("AccessDenied")
  }
  const scope = `${date.slice(0, 8)}/${expected.region}/s3/aws4_request`
  if (get("X-Amz-Credential") !== `${expected.accessKeyId}/${scope}`) {
    return refuse("InvalidAccessKeyId")
  }
  const encode = (text: string) =>
    encodeURIComponent(text).replace(/[!'()*]/g, (c) =>
      `%${c.charCodeAt(0).toString(16)}`.toUpperCase()
    )
  const query = [...url.searchParams]
    .filter(([name]) => name !== "X-Amz-Signature")
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .sort()
    .join("&")
  const signed = get("X-Amz-SignedHeaders")
  const headers = signed
    .split(";")
    .map((name) => `${name}:${headerValue(req, name) ?? ""}\n`)
    .join("")
  const canonical = `${req.method}\n${url.pathname}\n${query}\n${headers}\n${signed}\nUNSIGNED-PAYLOAD`
  const toSign = `AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256Hex(canonical)}`
  const key = scope
    .split("/")
    .reduce<Buffer | string>(
      (key, part) => hmac(key, part),
      `AWS4${expected.secretAccessKey}`
    )
  return hmac(key, toSign).toString("hex") === get("X-Amz-Signature")
    ? null
    : refuse("SignatureDoesNotMatch")
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()]
  if (Array.isArray(value)) return value.join(",")
  return value
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex")
}

function md5Hex(data: Uint8Array): string {
  return createHash("md5").update(data).digest("hex")
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest()
}

function handleListObjectsV2(
  url: URL,
  bucketName: string,
  bucket: Map<string, FakeS3Object>,
  pageSize: number,
  res: ServerResponse
): void {
  const prefix = url.searchParams.get("prefix") ?? ""
  const token = url.searchParams.get("continuation-token")
  const matchingKeys = Array.from(bucket.keys())
    .filter((key) => key.startsWith(prefix))
    .sort()

  const startIndex = token ? Number.parseInt(token, 10) : 0
  const slice = matchingKeys.slice(startIndex, startIndex + pageSize)
  const nextIndex = startIndex + slice.length
  const isTruncated = nextIndex < matchingKeys.length

  const contents = slice
    .map((key) => {
      const object = bucket.get(key)!
      return (
        `<Contents>` +
        `<Key>${escapeXml(key)}</Key>` +
        `<LastModified>${object.lastModified.toISOString()}</LastModified>` +
        `<Size>${object.bytes.byteLength}</Size>` +
        `</Contents>`
      )
    })
    .join("")

  const nextTokenXml = isTruncated
    ? `<NextContinuationToken>${nextIndex}</NextContinuationToken>`
    : ""

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
    `<Name>${escapeXml(bucketName)}</Name>` +
    `<Prefix>${escapeXml(prefix)}</Prefix>` +
    `<KeyCount>${slice.length}</KeyCount>` +
    `<MaxKeys>${pageSize}</MaxKeys>` +
    `<IsTruncated>${isTruncated ? "true" : "false"}</IsTruncated>` +
    nextTokenXml +
    contents +
    `</ListBucketResult>`

  res.writeHead(200, { "Content-Type": "application/xml" })
  res.end(xml)
}

function sendXmlError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string
): void {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Error><Code>${escapeXml(code)}</Code><Message>${escapeXml(message)}</Message></Error>`
  res.writeHead(status, { "Content-Type": "application/xml" })
  res.end(xml)
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks)
}

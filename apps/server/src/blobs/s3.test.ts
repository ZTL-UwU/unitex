import { once } from "node:events"
import {
  ClientRequest,
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo, Socket } from "node:net"

import { describe, expect, onTestFinished, test, vi } from "vitest"

import {
  hashContent,
  type BlobStore,
  type ContentHash,
} from "@unitex/project-model"
import {
  blobStoreContract,
  type BlobStoreHarness,
} from "@unitex/project-model/contract"

import { startFakeS3Server, type FakeS3Server } from "../../test/fake-s3.ts"
import { createS3BlobStore } from "./s3.ts"

const FAKE_ACCESS_KEY = "FAKE-TEST-ACCESS-KEY"
const FAKE_SECRET_KEY = "FAKE-TEST-SECRET-KEY-DO-NOT-LEAK"

const servers = new WeakMap<BlobStore, FakeS3Server>()

async function drain<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of items) out.push(item)
  return out
}

function openStore(
  server: FakeS3Server,
  bucket = "test-bucket",
  prefix = "blobs/"
) {
  return createS3BlobStore({
    endpoint: server.url,
    region: "us-east-1",
    bucket,
    prefix,
    accessKeyId: FAKE_ACCESS_KEY,
    secretAccessKey: FAKE_SECRET_KEY,
  })
}

const harness: BlobStoreHarness = {
  async open() {
    const server = await startFakeS3Server(["test-bucket"])
    const store = openStore(server)
    servers.set(store, server)
    return store
  },
  async reopen(store) {
    return openStore(servers.get(store)!)
  },
  async damage(store, hash) {
    const server = servers.get(store)!
    const bucket = server.buckets.get("test-bucket")!
    bucket.set(`blobs/${hash}`, {
      bytes: new Uint8Array([9, 9, 9]),
      lastModified: new Date(),
    })
  },
  async dispose(store) {
    await servers.get(store)?.close()
  },
}

describe("S3 blob store contract", () => {
  for (const { name, run } of blobStoreContract(harness)) {
    test(name, run)
  }
})

describe("S3 blob store specifics", () => {
  test("lists across multiple pages, decodes XML entities, and handles prefix with space", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    server.pageSize = 2
    try {
      const store = openStore(server, "test-bucket", "my blobs")
      const expected: ContentHash[] = []
      for (let i = 0; i < 5; i++) {
        expected.push(await store.put(new Uint8Array([i, i + 1])))
      }
      server.buckets.get("test-bucket")!.set("my blobs/not-a-hash.tmp", {
        bytes: new Uint8Array([0]),
        lastModified: new Date(),
      })

      const listed: ContentHash[] = []
      for await (const blob of store.list()) listed.push(blob.hash)
      expect(listed.sort()).toEqual(expected.sort())

      // Verify XML entities in <Key> and <NextContinuationToken> are decoded.
      const h1 = "1".repeat(64) as ContentHash
      const h2 = "2".repeat(64) as ContentHash
      const ampStore = openStore(server, "test-bucket", "a&b")
      let seenToken: string | null = null
      server.nextHandler = (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/xml" })
        res.end(
          `<ListBucketResult><IsTruncated>true</IsTruncated>` +
            `<NextContinuationToken>tok&amp;1</NextContinuationToken>` +
            `<Contents><Key>a&amp;b/${h1}</Key><Size>3</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>` +
            `</ListBucketResult>`
        )
        server.nextHandler = (req2, res2) => {
          const parsed = new URL(req2.url ?? "/", "http://127.0.0.1")
          seenToken = parsed.searchParams.get("continuation-token")
          res2.writeHead(200, { "Content-Type": "application/xml" })
          res2.end(
            `<ListBucketResult><IsTruncated>false</IsTruncated>` +
              `<Contents><Key>a&amp;b/${h2}</Key><Size>4</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>` +
              `</ListBucketResult>`
          )
        }
      }

      const decoded: ContentHash[] = []
      for await (const item of ampStore.list()) decoded.push(item.hash)
      expect(seenToken).toBe("tok&1")
      expect(decoded).toEqual([h1, h2])
    } finally {
      await server.close()
    }
  })

  test("rejects redirects and invalid 200 responses on put, has, and list", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    try {
      const store = openStore(server)
      const hash = "a".repeat(64) as ContentHash

      // 302 redirect on put must reject, not follow.
      server.nextHandler = (_req, res) => {
        res.writeHead(302, { Location: "/login" }).end()
      }
      await expect(store.put(new Uint8Array([1]))).rejects.toThrow(/302/)

      // 200 without ETag on put must reject.
      server.nextHandler = (_req, res) => {
        res.writeHead(200).end()
      }
      await expect(store.put(new Uint8Array([1]))).rejects.toThrow(/ETag/i)

      // 200 without ETag or Content-Length on has must reject.
      server.nextHandler = (_req, res) => {
        res.writeHead(200, { "Content-Length": "5" }).end()
      }
      await expect(store.has(hash)).rejects.toThrow(/ETag/i)

      server.nextHandler = (_req, res) => {
        res.writeHead(200, { ETag: '"abc"' }).end()
      }
      await expect(store.has(hash)).rejects.toThrow(/Content-Length/i)

      // list rejects missing wrapper, missing IsTruncated, invalid own-key fields, missing or repeated token.
      const badListBodies = [
        "<html>not xml</html>",
        "<ListBucketResult><IsTruncated>false</IsTruncated>",
        "<ListBucketResult></ListBucketResult>",
        `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>blobs/${hash}</Key><Size>nope</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents></ListBucketResult>`,
        `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>blobs/${hash}</Key><Size>5</Size><LastModified>not-a-date</LastModified></Contents></ListBucketResult>`,
        "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>",
      ]
      for (const body of badListBodies) {
        server.nextHandler = (_req, res) => {
          res.writeHead(200, { "Content-Type": "application/xml" }).end(body)
        }
        await expect(drain(store.list())).rejects.toThrow()
      }

      // Repeated continuation token must reject.
      server.nextHandler = (_req, res) => {
        res
          .writeHead(200, { "Content-Type": "application/xml" })
          .end(
            "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken></ListBucketResult>"
          )
        server.nextHandler = (_req2, res2) => {
          res2
            .writeHead(200, { "Content-Type": "application/xml" })
            .end(
              "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken></ListBucketResult>"
            )
        }
      }
      await expect(drain(store.list())).rejects.toThrow(/token/i)
    } finally {
      await server.close()
    }
  })

  test("retries 5xx and 429 responses up to the limit", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    try {
      const store = openStore(server)
      server.failNext = [500, 429, 503]
      const hash = await store.put(new Uint8Array([1, 2, 3]))
      expect(Array.from((await store.get(hash))!)).toEqual([1, 2, 3])

      server.failNext = [503, 503, 503, 503, 503]
      await expect(store.get(hash)).rejects.toThrow(/503/)
    } finally {
      await server.close()
    }
  })

  test("validates options at creation and virtual-host addresses", async () => {
    const valid = {
      endpoint: "http://127.0.0.1:9000",
      region: "us-east-1",
      bucket: "test-bucket",
      accessKeyId: FAKE_ACCESS_KEY,
      secretAccessKey: FAKE_SECRET_KEY,
    }

    expect(() =>
      createS3BlobStore({ ...valid, accessKeyId: "bad key" })
    ).toThrow()
    expect(() =>
      createS3BlobStore({ ...valid, secretAccessKey: "bad\nkey" })
    ).toThrow()
    expect(() =>
      createS3BlobStore({
        ...valid,
        endpoint: "http://user:pass@127.0.0.1:9000",
      })
    ).toThrow()
    expect(() =>
      createS3BlobStore({ ...valid, endpoint: "ftp://example.com" })
    ).toThrow()
    expect(() => createS3BlobStore({ ...valid, prefix: "a/../b" })).toThrow()
    expect(() => createS3BlobStore({ ...valid, prefix: "./blobs" })).toThrow()
    // Virtual-host style on an IP address would silently drop the bucket name.
    expect(() =>
      createS3BlobStore({ ...valid, forcePathStyle: false })
    ).toThrow()

    // Virtual-host style on a real hostname puts the bucket in the host.
    const originalFetch = globalThis.fetch
    let seenUrl = ""
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      seenUrl = input instanceof Request ? input.url : String(input)
      return new Response(null, {
        status: 200,
        headers: { ETag: '"abc"', "Content-Length": "1" },
      })
    }) as typeof fetch
    try {
      const vhostStore = createS3BlobStore({
        ...valid,
        endpoint: "https://s3.example.com",
        forcePathStyle: false,
      })
      await vhostStore.has("0".repeat(64) as ContentHash)
      expect(new URL(seenUrl).hostname).toBe("test-bucket.s3.example.com")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("rejects on refused access, wrong bucket, unclear 404, and network errors without leaking secrets", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    try {
      const store = openStore(server)
      const hash = await store.put(new Uint8Array([1, 2, 3]))

      // Unclear 404 (no XML body) on get must check bucket and reject if missing.
      const wrongBucketStore = openStore(server, "does-not-exist")
      server.nextHandler = (_req, res) => {
        res.writeHead(404).end()
      }
      await expect(wrongBucketStore.get(hash)).rejects.toThrow(/404/)

      // Refused access (403) including list().
      server.denyAccess = true
      for (const action of [
        () => store.get(hash),
        () => store.has(hash),
        () => store.put(new Uint8Array([4])),
        () => store.delete(hash),
        () => drain(store.list()),
      ]) {
        const error = await action().catch((e: unknown) => e)
        expect(error).toBeInstanceOf(Error)
        const serialized = `${(error as Error).message} ${String((error as Error).cause ?? "")}`
        expect(serialized).toContain("403")
        expect(serialized).not.toContain(FAKE_ACCESS_KEY)
        expect(serialized).not.toContain(FAKE_SECRET_KEY)
      }

      // Wrong bucket rejects.
      server.denyAccess = false
      await expect(wrongBucketStore.get(hash)).rejects.toThrow(
        /NoSuchBucket|404/
      )
      await expect(wrongBucketStore.has(hash)).rejects.toThrow(/404/)
      await expect(wrongBucketStore.delete(hash)).rejects.toThrow(
        /NoSuchBucket|404/
      )

      // Signing error must not leak the secret in message or cause.
      const originalImportKey = crypto.subtle.importKey
      crypto.subtle.importKey = async () => {
        throw new Error(`boom ${FAKE_SECRET_KEY}`)
      }
      try {
        const signErr = await store.has(hash).catch((e: unknown) => e)
        expect(signErr).toBeInstanceOf(Error)
        expect((signErr as Error).message).not.toContain(FAKE_SECRET_KEY)
        expect((signErr as Error).cause).toBeUndefined()
      } finally {
        crypto.subtle.importKey = originalImportKey
      }
    } finally {
      await server.close()
    }

    // Closed server -> network error without credentials.
    const deadStore = openStore(server)
    const err = await deadStore
      .has("0".repeat(64) as ContentHash)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    const serialized = `${(err as Error).message} ${String((err as Error).cause ?? "")}`
    expect(serialized).not.toContain(FAKE_ACCESS_KEY)
    expect(serialized).not.toContain(FAKE_SECRET_KEY)
  })

  test("times out when idle and wraps mid-body read errors", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    try {
      const store = openStore(server)
      const hash = "b".repeat(64) as ContentHash

      // Stalled response times out after 30s idle (using fake timers for speed).
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      try {
        let arrived!: () => void
        const requestArrived = new Promise<void>((resolve) => {
          arrived = resolve
        })
        server.nextHandler = (_req, res) => {
          res.writeHead(200, { "Content-Type": "application/octet-stream" })
          res.flushHeaders()
          arrived()
        }
        const pending = store.get(hash)
        const caught = pending.catch((e: unknown) => e)
        await requestArrived
        await vi.advanceTimersByTimeAsync(31_000)
        const error = await caught
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toMatch(/timed out/i)
      } finally {
        vi.useRealTimers()
      }

      // Mid-body socket drop is wrapped like other network errors.
      server.nextHandler = (_req, res) => {
        res.writeHead(200, { "Content-Length": "100" })
        res.write(Buffer.from([1, 2, 3]))
        res.destroy()
      }
      await expect(store.get(hash)).rejects.toThrow(/S3 get failed/i)
    } finally {
      await server.close()
    }
  })

  test("keeps a slow download going while bytes still arrive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const originalFetch = globalThis.fetch
    try {
      const content = new Uint8Array([1, 2, 3, 4])
      let sent = 0
      // Each byte takes 20 s, so the whole download takes longer than the limit.
      globalThis.fetch = async (_input, init) =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              start(controller) {
                init?.signal?.addEventListener("abort", () => {
                  controller.error(init.signal?.reason)
                })
              },
              async pull(controller) {
                if (sent === content.length) {
                  controller.close()
                  return
                }
                await new Promise((resolve) => setTimeout(resolve, 20_000))
                if (init?.signal?.aborted) return
                controller.enqueue(content.slice(sent, ++sent))
              },
            },
            { highWaterMark: 0 }
          ),
          { status: 200 }
        )
      const store = createS3BlobStore({
        endpoint: "http://127.0.0.1:9000",
        region: "us-east-1",
        bucket: "test-bucket",
        accessKeyId: FAKE_ACCESS_KEY,
        secretAccessKey: FAKE_SECRET_KEY,
      })

      let result: unknown
      const pending = store.get(await hashContent(content)).then(
        (bytes) => (result = bytes),
        (error: unknown) => (result = error)
      )
      while (result === undefined) await vi.advanceTimersByTimeAsync(20_000)
      await pending
      expect(result).toEqual(content)
    } finally {
      globalThis.fetch = originalFetch
      vi.useRealTimers()
    }
  })

  test("a large file is sent only as fast as it is taken", async () => {
    const received: Buffer[] = []
    const server = createServer().listen(0, "127.0.0.1")
    const write = vi.spyOn(ClientRequest.prototype, "write")
    onTestFinished(() => {
      write.mockRestore()
      server.close()
      server.closeAllConnections()
    })
    await once(server, "listening")
    const store = createS3BlobStore({
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      region: "us-east-1",
      bucket: "test-bucket",
      accessKeyId: FAKE_ACCESS_KEY,
      secretAccessKey: FAKE_SECRET_KEY,
    })
    const content = new Uint8Array(30 * 1024 * 1024).map((_, i) => i >> 12)
    const arrived = once(server, "request")
    const stored = store.put(content)
    const [request, response] = (await arrived) as [
      IncomingMessage,
      ServerResponse,
    ]
    // Nobody reads yet, so it stops once the system's buffers are full.
    let count = 0
    while (count !== write.mock.calls.length) {
      count = write.mock.calls.length
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const parts = write.mock.calls.map(([part]) => (part as Uint8Array).length)
    expect(parts.reduce((a, b) => a + b)).toBeLessThan(content.length / 2)
    request.on("data", (part: Buffer) => received.push(part))
    request.on("end", () => response.setHeader("etag", "x").end())
    await stored
    expect(Buffer.concat(received).equals(content)).toBe(true)
  })

  test("a refused upload ends its connection, although nobody read it", async () => {
    const server = createServer((_, response) => {
      response.writeHead(403).end("<Error><Code>AccessDenied</Code></Error>")
    }).listen(0, "127.0.0.1")
    onTestFinished(() => {
      server.close()
      server.closeAllConnections()
    })
    const connected = once(server, "connection")
    await once(server, "listening")
    const store = createS3BlobStore({
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      region: "us-east-1",
      bucket: "test-bucket",
      accessKeyId: FAKE_ACCESS_KEY,
      secretAccessKey: FAKE_SECRET_KEY,
    })
    const stored = store.put(new Uint8Array(30 * 1024 * 1024))
    const [socket] = (await connected) as [Socket]
    const closed = new Promise((resolve) => socket.once("close", resolve))
    socket.on("error", () => {})
    await expect(stored).rejects.toThrow("403")
    socket.resume()
    await closed
  })

  test("rejects invalid hashes before sending any request", async () => {
    const server = await startFakeS3Server(["test-bucket"])
    try {
      const store = openStore(server)
      const bad = "../../etc/passwd" as ContentHash
      await expect(store.get(bad)).rejects.toThrow()
      await expect(store.has(bad)).rejects.toThrow()
      await expect(store.delete(bad)).rejects.toThrow()
      expect(server.requestCount).toBe(0)
    } finally {
      await server.close()
    }
  })
})

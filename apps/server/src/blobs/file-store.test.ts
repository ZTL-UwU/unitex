import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, onTestFinished, test } from "vitest"

import {
  hashContent,
  type Bytes,
  type ContentHash,
} from "@unitex/project-model"

import { startFakeS3Server } from "../../test/fake-s3.ts"
import { createDiskBlobStore } from "./disk.ts"
import { checkedParts, type FileStore } from "./file-store.ts"
import { createS3BlobStore } from "./s3.ts"

const s3At = (endpoint: string) =>
  createS3BlobStore({
    endpoint,
    region: "us-east-1",
    bucket: "test-bucket",
    accessKeyId: "FAKE-TEST-ACCESS-KEY",
    secretAccessKey: "FAKE-TEST-SECRET-KEY-DO-NOT-LEAK",
  })

const stores: Record<string, () => Promise<FileStore>> = {
  async disk() {
    const folder = await mkdtemp(join(tmpdir(), "unitex-files-"))
    onTestFinished(() => rm(folder, { recursive: true }))
    return createDiskBlobStore(folder)
  },
  async S3() {
    const server = await startFakeS3Server()
    onTestFinished(() => server.close())
    return s3At(server.url)
  },
}

const bytesOf = async (parts: ReadableStream<Bytes>) =>
  new Uint8Array(await new Response(parts).arrayBuffer())

describe.each(Object.entries(stores))("reading from %s", (_, open) => {
  test.each([0, 1, 1_000_000])("gives all %d bytes", async (size) => {
    const store = await open()
    const content = new Uint8Array(size).map((_, i) => i * 7)
    const hash = await store.put(content)
    const parts = checkedParts((await store.read(hash))!, { hash, size })
    expect(Buffer.compare(await bytesOf(parts), content)).toBe(0)
  })

  test("gives null for a file that is not there", async () => {
    expect(await (await open()).read("a".repeat(64) as ContentHash)).toBeNull()
  })

  test("can end before all is read", async () => {
    const store = await open()
    const hash = await store.put(new Uint8Array(1_000_000))
    const reader = (await store.read(hash))!.getReader()
    await reader.read()
    await reader.cancel()
    expect((await reader.read()).done).toBe(true)
  })
})

test("S3 sends only as fast as the file is taken, and stops with the reader", async () => {
  const total = 200
  let sent = 0
  const server = createServer((_, response: ServerResponse) => {
    response.writeHead(200)
    const more = () => {
      while (sent < total) {
        sent++
        if (!response.write(new Uint8Array(1024 * 1024))) {
          return void response.once("drain", more)
        }
      }
      response.end()
    }
    more()
  }).listen(0, "127.0.0.1")
  onTestFinished(() => void server.close())
  await once(server, "listening")
  const arrived = once(server, "request")
  const store = s3At(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  )
  const reader = (await store.read("a".repeat(64) as ContentHash))!.getReader()
  const [, response] = (await arrived) as [unknown, ServerResponse]
  const closed = once(response, "close")
  await reader.read()
  // Until the system's buffers are full.
  let before = -1
  while (before !== sent) {
    before = sent
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  expect(sent).toBeLessThan(total / 2)
  await reader.cancel()
  await closed
})

describe("checkedParts", () => {
  const part = (...bytes: number[]): Bytes => new Uint8Array(bytes)
  const from = (...parts: Bytes[]) =>
    new ReadableStream<Bytes>({
      start(controller) {
        for (const each of parts) controller.enqueue(each)
        controller.close()
      },
    })

  /** What gets through, and how it ended. */
  async function taken(parts: ReadableStream<Bytes>) {
    const out: number[] = []
    try {
      for await (const each of parts) out.push(...each)
      return { out, error: null }
    } catch (error) {
      return { out, error: String(error) }
    }
  }

  test.each([
    ["changed", [part(1, 2), part(3, 5)]],
    ["too short", [part(1, 2), part(3)]],
    ["too long", [part(1, 2), part(3, 4), part(5)]],
    ["changed, with an empty end", [part(1, 2, 3, 5), part()]],
    ["empty", []],
  ])("never lets a file through that is %s", async (_, parts) => {
    const hash = await hashContent(part(1, 2, 3, 4))
    const { out, error } = await taken(
      checkedParts(from(...parts), { hash, size: 4 })
    )
    expect(error).toMatch("is damaged")
    expect(out.length).toBeLessThan(4)
  })
})

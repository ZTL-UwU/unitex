import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, onTestFinished, test } from "vitest"

import {
  hashContent,
  type Bytes,
  type ContentHash,
} from "@unitex/project-model"

import { createDiskBlobStore } from "./disk.ts"
import { checkedParts } from "./file-store.ts"

async function open() {
  const folder = await mkdtemp(join(tmpdir(), "unitex-files-"))
  onTestFinished(() => rm(folder, { recursive: true }))
  return createDiskBlobStore(folder)
}

const bytesOf = async (parts: ReadableStream<Bytes>) =>
  new Uint8Array(await new Response(parts).arrayBuffer())

describe("reading from disk", () => {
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

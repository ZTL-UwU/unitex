import { expect, test, vi } from "vitest"
import { cleanCheckpointFiles, withCheckpointFile } from "./storage.ts"

test("a second worker collects an abandoned file without deleting a live worker's file", async () => {
  const files = new Set(["unrelated"])
  const held = new Set<string>()
  const dir = {
    keys: () => files.keys(),
    async removeEntry(name: string) {
      files.delete(name)
    },
    async getFileHandle(name: string) {
      files.add(name)
      return {
        async createSyncAccessHandle() {
          return { close() {} }
        },
      }
    },
  }
  vi.stubGlobal("navigator", {
    storage: {
      async getDirectory() {
        return {
          async getDirectoryHandle() {
            return dir
          },
        }
      },
    },
    locks: {
      async request(name: string, ...args: unknown[]) {
        const run = args.at(-1) as (lock: object | null) => Promise<unknown>
        if (held.has(name)) return run(null)
        held.add(name)
        try {
          return await run({})
        } finally {
          held.delete(name)
        }
      },
    },
  })
  try {
    await withCheckpointFile(async (a) => {
      expect(a).toBeDefined()
      files.add("worker-" + crypto.randomUUID())
      await withCheckpointFile(async (b) => {
        expect(b).toBeDefined()
        expect(files.size).toBe(3)
        await cleanCheckpointFiles()
        expect(files.size).toBe(3)
      })
      expect(files.size).toBe(2)
    })
    expect([...files]).toEqual(["unrelated"])
    await expect(
      withCheckpointFile(async () => {
        throw Error("caller")
      })
    ).rejects.toThrow("caller")
    expect(held.size).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})

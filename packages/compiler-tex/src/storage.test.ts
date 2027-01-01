import { expect, test, vi } from "vitest"
import {
  cleanCheckpointFiles,
  isInMemory,
  openCheckpointFile,
  withCheckpointFile,
} from "./storage.ts"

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

test("tells a file in memory by how long each read takes", () => {
  const isSlow = (costOf: (count: number) => number) => {
    let time = 0
    let count = 0
    const file = {
      read: () => ((time += costOf(count++)), 1),
      write: () => 1,
      truncate() {},
    }
    return isInMemory(file, () => time)
  }
  expect(isSlow(() => 0.07)).toBe(true)
  expect(isSlow(() => 0.01)).toBe(false)
  // The computer was busy most of the time.
  expect(isSlow((count) => (count < 400 ? 0.2 : 0.002))).toBe(false)
})

test("goes on without a file that cannot be used", async () => {
  const full = () => {
    throw new DOMException("No room", "QuotaExceededError")
  }
  const works = { read: () => 1, write: () => 1, truncate() {}, close() {} }
  const openWith = async (createSyncAccessHandle: () => object) => {
    const dir = {
      keys: () => [],
      async removeEntry() {},
      getFileHandle: async () => ({
        createSyncAccessHandle: async () => createSyncAccessHandle(),
      }),
    }
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({ quota: 1000, usage: 200 }),
        getDirectory: async () => ({ getDirectoryHandle: async () => dir }),
      },
      locks: {
        request: async (_: string, run: (lock: object) => unknown) => run({}),
      },
    })
    try {
      return await openCheckpointFile()
    } finally {
      vi.unstubAllGlobals()
    }
  }
  const none = { file: undefined, room: 0, isSlow: false }
  expect(await openWith(() => works)).toEqual({
    file: works,
    room: 400,
    isSlow: false,
  })
  const close = vi.fn()
  let time = 0
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (time += 4))
  try {
    expect(await openWith(() => ({ ...works, close }))).toEqual({
      ...none,
      isSlow: true,
    })
    expect(close).toHaveBeenCalledOnce()
  } finally {
    clock.mockRestore()
  }
  expect(await openWith(() => ({ ...works, write: full }))).toEqual(none)
  expect(await openWith(() => ({ ...works, read: full }))).toEqual(none)
  // It fails also when it is closed.
  const broken = { ...works, truncate: full, close: full }
  expect(await openWith(() => broken)).toEqual(none)
  expect((await openWith(full)).file).toBeUndefined()
})

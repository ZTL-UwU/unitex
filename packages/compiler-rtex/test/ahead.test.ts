import { afterEach, expect, test, vi } from "vitest"

import type { LoadRequest } from "../src/ahead-load.ts"
import { article, Workbench } from "./setup.ts"

// In a file of their own, because a page remembers what it has loaded.
const Real = globalThis.Worker
const files = { "main.tex": article("Hi.") }
afterEach(() => {
  globalThis.Worker = Real
  vi.restoreAllMocks()
})

test("a session may wait longer for its first files than an engine may be silent", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockReturnValue(null)
  vi.spyOn(Storage.prototype, "setItem").mockReturnValue()
  globalThis.Worker = class extends Real {
    override postMessage(message: unknown, moved?: unknown) {
      const { role, hashes } = message as Partial<LoadRequest>
      if (role !== "ahead") {
        return super.postMessage(message, moved as Transferable[])
      }
      const say = (data: string | null) =>
        this.dispatchEvent(new MessageEvent("message", { data }))
      hashes!.slice(0, 2).forEach(say)
      setTimeout(() => say(null), 6000)
    }
  }
  // Three seconds of silence would be too many.
  const { session } = await Workbench.open(files, { timeoutMs: 12_000 })
  await session.close()
})

test("a session ends the worker that loads ahead if it cannot begin", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockReturnValue(null)
  const workers: { isEnded: boolean }[] = []
  globalThis.Worker = class extends Real {
    isEnded = false
    constructor(url: string | URL, options?: WorkerOptions) {
      if (workers.length > 0) throw new Error("No more workers")
      super(url, options)
      workers.push(this)
    }
    override terminate() {
      this.isEnded = true
      super.terminate()
    }
  }
  await expect(Workbench.open(files)).rejects.toThrow("No more workers")
  expect(workers).toEqual([expect.objectContaining({ isEnded: true })])
})

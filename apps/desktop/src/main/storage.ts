import { join } from "node:path"
import { Worker } from "node:worker_threads"

import type { StorageReply, StorageRequest } from "../messages.ts"

/** The worker answers synchronously, in message order. If it dies, even
 * requests already sent must fail. A restart opens the durable log again. */
export function storageWorker(folder: string) {
  const worker = new Worker(join(import.meta.dirname, "storage.cjs"), {
    workerData: join(folder, "projects.sqlite"),
  })
  const pending: ((reply: StorageReply) => void)[] = []
  let stopped = false
  let isClosing = false
  worker.on("message", (reply: StorageReply) => pending.shift()!(reply))
  worker.on("error", (error) => console.error("Storage worker failed", error))
  worker.on("exit", () => {
    stopped = true
    for (const resolve of pending.splice(0)) resolve({ error: "failed" })
  })
  /** Stores what was asked for until now, then ends the worker. */
  const close = () =>
    new Promise<void>((done) => {
      isClosing = true
      if (stopped) return done()
      worker.once("exit", () => done())
      worker.postMessage(null)
    })
  const ask = (request: StorageRequest) =>
    new Promise<StorageReply>((resolve) => {
      if (stopped) return resolve({ error: "failed" })
      // A closing page hands over a large edit in one go, up to 512 parts.
      if (pending.length >= 1024) return resolve({ error: "limit" })
      worker.postMessage(request)
      pending.push(resolve)
    })
  /** It ended by itself. */
  const hasDied = () => stopped && !isClosing
  return { ask, close, hasDied }
}

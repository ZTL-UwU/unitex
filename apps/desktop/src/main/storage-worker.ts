import { parentPort, workerData } from "node:worker_threads"

import type { StorageRequest } from "../messages.ts"
import { sqlite } from "./sqlite.ts"

const store = sqlite(workerData as string)
parentPort!.on("message", (request: StorageRequest | null) => {
  if (!request) {
    store.close()
    parentPort!.close()
    return
  }
  parentPort!.postMessage(store.request(request))
})

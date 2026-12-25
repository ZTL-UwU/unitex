import type { Bytes } from "@unitex/project-model"

import type { LanguageServer } from "./lsp.ts"
import type { FromWorker, ToWorker, Watching } from "./messages.ts"

/** What a server in the browser needs from the page. */
export interface ServerHost {
  onWatch(watching: Watching): void
  /** Answer with `addPackage`. */
  onPackage(name: string): void
  /** It has ended by itself, and nothing works any more. */
  onCrash(detail: string): void
}

/** A server that cannot read files or packages itself. */
export interface BrowserServer extends LanguageServer {
  /** After the latest answer. */
  readonly memoryBytes: number
  /** Null if it cannot be had. */
  addPackage(name: string, archive: Bytes | null): void
  /** Ends it, whatever it is doing. */
  close(): void
}

interface Waiting {
  resolve: (answer: never) => void
  reject: (error: Error) => void
}

/** Tinymist in a worker of its own. */
export class WorkerClient implements BrowserServer {
  memoryBytes = 0
  readonly #worker: Worker
  readonly #waiting = new Map<number, Waiting>()
  #lastId = 0
  #isClosed = false

  constructor(module: WebAssembly.Module, host: ServerHost) {
    this.#worker = new Worker(
      new URL("./tinymist-worker.ts", import.meta.url),
      { type: "module" }
    )
    const crash = (detail: string) => {
      if (this.#isClosed) return
      this.close()
      host.onCrash(detail)
    }
    this.#worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      switch (data.type) {
        case "answer":
          this.memoryBytes = data.memoryBytes
          this.#take(data.id)?.resolve(data.answer as never)
          break
        case "refusal":
          this.#take(data.id)?.reject(new Error(data.detail))
          break
        case "watch":
          host.onWatch(data.watching)
          break
        case "package":
          host.onPackage(data.name)
          break
        case "bad-package":
          console.warn(`Tinymist cannot use ${data.name}: ${data.problem}`)
          break
        case "crash":
          crash(data.detail)
      }
    }
    this.#worker.onerror = (event) => {
      event.preventDefault()
      // Empty if the script itself could not be loaded.
      crash(event.message || "The worker could not start")
    }
    this.#send({ type: "start", module })
  }

  request<Answer>(method: string, params: unknown): Promise<Answer> {
    if (this.#isClosed) return Promise.reject(ended())
    return new Promise((resolve, reject) => {
      const id = ++this.#lastId
      this.#waiting.set(id, { resolve, reject })
      this.#send({ type: "request", id, method, params })
    })
  }

  notify(method: string, params: unknown) {
    this.#send({ type: "notify", method, params })
  }

  addPackage(name: string, archive: Bytes | null) {
    this.#send({ type: "package", name, archive })
  }

  close() {
    this.#isClosed = true
    this.#worker.terminate()
    for (const { reject } of this.#waiting.values()) reject(ended())
    this.#waiting.clear()
  }

  #take(id: number): Waiting | undefined {
    const waiting = this.#waiting.get(id)
    this.#waiting.delete(id)
    return waiting
  }

  #send(message: ToWorker) {
    if (!this.#isClosed) this.#worker.postMessage(message)
  }
}

const ended = () => new Error("Tinymist has ended")

import { CompilerError } from "@unitex/compiler-api"
import type { FileContent, ProjectPath } from "@unitex/project-model"

import type { Assets } from "./assets.ts"
import { MemoryWatch } from "./memory.ts"
import type { Replies, Request, Response } from "./messages.ts"

type Reply = Replies[Request["type"]]

/** One worker, from its start to its end. Ending it is the only way to stop it. */
export class WorkerClient {
  /** What the worker's files are now. */
  files: ReadonlyMap<ProjectPath, FileContent> = new Map()
  hasCjkFonts = false
  readonly memory = new MemoryWatch()
  /** Settles once the worker can build. */
  readonly ready: Promise<unknown>

  readonly #worker: Worker
  #waiting: {
    resolve: (value: Reply) => void
    reject: (error: CompilerError) => void
  } | null = null
  #ended: CompilerError | null = null

  constructor(assets: Promise<Assets>) {
    this.#worker = new Worker(new URL("./typst-worker.ts", import.meta.url), {
      type: "module",
    })
    this.#worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if ("error" in data) this.end(new CompilerError(data.error))
      else {
        const waiting = this.#waiting
        this.#waiting = null
        waiting?.resolve(data.value)
      }
    }
    this.#worker.onerror = (event) =>
      this.end(
        new CompilerError({
          reason: "crash",
          // Empty if the script itself could not be loaded.
          detail: event.message || "The Typst worker could not start",
        })
      )
    this.ready = assets.then(
      ({ module, fonts }) => this.#send({ type: "start", module, fonts }),
      (error: unknown) => {
        const detail = `Typst could not be loaded: ${String(error)}`
        this.end(new CompilerError({ reason: "crash", detail }))
        throw this.#ended
      }
    )
    // Whoever needs the worker next sees the error. Perhaps nobody does.
    this.ready.catch(() => {})
  }

  /** One at a time. */
  async call<Type extends Request["type"]>(
    request: Extract<Request, { type: Type }>
  ): Promise<Replies[Type]> {
    await this.ready
    return (await this.#send(request)) as Replies[Type]
  }

  /** Stops the worker at once, whatever it is doing. */
  end(error: CompilerError) {
    if (this.#ended) return
    this.#ended = error
    this.#worker.terminate()
    this.#waiting?.reject(error)
    this.#waiting = null
  }

  #send(request: Request): Promise<Reply> {
    if (this.#ended) return Promise.reject(this.#ended)
    return new Promise((resolve, reject) => {
      this.#waiting = { resolve, reject }
      this.#worker.postMessage(request)
    })
  }
}

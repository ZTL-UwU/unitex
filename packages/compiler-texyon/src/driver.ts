import {
  CompilerError,
  type BuildOptions,
  type CompileEvent,
  type CompileRequest,
  type CompilerDriver,
  type EngineInfo,
  type ExportResult,
  type PageLocation,
  type Session,
  type SourceLocation,
} from "@unitex/compiler-api"
import type { FileChange, ProjectSnapshot } from "@unitex/project-model"

import { assetUrls } from "./assets.ts"
import { EventQueue } from "./event-queue.ts"
import type { CallName, Calls, Request, Response } from "./messages.ts"
import { texyonBundleUrl } from "./policy.ts"

export interface TexyonDriverOptions {
  /**
   * Texyon's package bundle for TeX Live 2026: `texyonBundleUrl`, or one on the
   * page's own origin. The server must answer range requests with 206. Without
   * it, only the common packages in the engine's own pack can be used.
   */
  bundleUrl?: string
}

/** Texyon in a Web Worker. Its scripts need the policy in policy.ts. */
export function createTexyonDriver({
  bundleUrl,
}: TexyonDriverOptions = {}): CompilerDriver {
  const bundle = bundleUrl === undefined ? null : knownUrl(bundleUrl)
  return {
    id: "texyon",
    language: "latex",
    probe: async (): Promise<EngineInfo> => ({
      name: "Texyon",
      version: "0.4.0",
      fingerprint: bundle ?? "no-packages",
      // Its own port of XeTeX, with LaTeX and packages from TeX Live 2026.
      provides: [{ language: "latex", engine: "xelatex", texlive: "2026" }],
      incremental: true,
      missing: [],
    }),
    async open(project, options) {
      const { requirement } = project
      if (requirement.language !== "latex") {
        throw usage("This driver only builds LaTeX projects")
      }
      const worker = new Worker(
        new URL("./texyon-worker.ts", import.meta.url),
        { type: "module" }
      )
      const session = new TexyonProxy(worker, options)
      await session.open(project, bundle)
      return session
    },
  }
}

function knownUrl(url: string): string {
  const { protocol, host, href } = new URL(url, location.href)
  const isOwn = protocol === location.protocol && host === location.host
  if (!isOwn && href !== texyonBundleUrl) {
    throw usage(`Neither on this page's origin nor Texyon's bundle: ${href}`)
  }
  return href
}

interface Waiting {
  resolve(output: never): void
  reject(error: CompilerError): void
}

/** The session is in the worker. This side ends it when it takes too long. */
class TexyonProxy implements Session {
  readonly #worker: Worker
  readonly #timeoutMs: number
  readonly #waiting = new Map<number, Waiting>()
  #nextId = 0
  #events: EventQueue | null = null
  #isBusy = false
  #hasCompiled = false
  /** Set once only `close` works. */
  #ended: CompilerError | null = null
  #isClosed = false

  constructor(worker: Worker, { timeoutMs }: BuildOptions) {
    this.#worker = worker
    this.#timeoutMs = timeoutMs
    worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if (data.type === "event") return this.#events?.push(data.event)
      const waiting = this.#waiting.get(data.id)
      this.#waiting.delete(data.id)
      if (data.type === "reply") waiting?.resolve(data.output as never)
      else waiting?.reject(new CompilerError(data.error))
    }
    worker.onerror = (event) =>
      this.#end(
        crash(
          // Empty if the script itself could not be loaded.
          event.message || "The Texyon worker could not start"
        )
      )
  }

  async open(
    { requirement, files }: ProjectSnapshot,
    bundleUrl: string | null
  ) {
    const { main } = requirement
    const contents = new Map(files.map(({ path, content }) => [path, content]))
    const input = { files: contents, main, urls: assetUrls(), bundleUrl }
    try {
      await this.#withTimeout(this.#call("open", input))
    } catch (error) {
      this.#end(error as CompilerError)
      throw error
    }
  }

  update(changes: FileChange[]) {
    this.#checkUsable()
    this.#send({ type: "update", changes })
  }

  compile(request: CompileRequest): AsyncIterable<CompileEvent> {
    this.#start()
    this.#hasCompiled = true
    const { revision } = request
    const events = new EventQueue()
    this.#events = events
    void events.last.then(() => (this.#isBusy = false))
    this.#withTimeout(this.#call("compile", request)).catch(
      (error: CompilerError) => {
        this.#end(error)
        const { failure } = error
        events.push(
          failure
            ? { type: "failed", revision, ...failure }
            : { type: "cancelled", revision }
        )
      }
    )
    return events
  }

  async export(): Promise<ExportResult> {
    this.#checkUsable()
    if (!this.#hasCompiled) throw usage("Nothing was compiled yet")
    this.#start()
    try {
      return await this.#withTimeout(this.#call("export", null))
    } catch (error) {
      if ((error as CompilerError).failure) this.#end(error as CompilerError)
      throw error
    } finally {
      this.#isBusy = false
    }
  }

  cancel() {
    if (this.#isBusy && !this.#ended) this.#send({ type: "cancel" })
  }

  async close() {
    this.#isClosed = true
    this.#end(
      new CompilerError({
        reason: "cancelled",
        detail: "The session was closed",
      })
    )
  }

  sourceToPage = (location: SourceLocation) =>
    this.#ask("sourceToPage", location)
  pageToSource = (location: PageLocation) => this.#ask("pageToSource", location)
  commands = () => this.#ask("commands", null)
  drawPages = (pages: number[], scale: number) =>
    this.#ask("drawPages", { pages, scale })
  async prepare(location: SourceLocation) {
    await this.#ask("prepare", location)
  }

  async #ask<Name extends CallName>(name: Name, input: Calls[Name]["input"]) {
    this.#checkUsable()
    return this.#call(name, input)
  }

  #checkUsable() {
    if (this.#isClosed) throw usage("The session is closed")
    if (this.#ended) throw usage("The session has failed")
  }

  #start() {
    this.#checkUsable()
    if (this.#isBusy) throw usage("Another compile or export is running")
    this.#isBusy = true
  }

  #call<Name extends CallName>(
    type: Name,
    input: Calls[Name]["input"]
  ): Promise<Calls[Name]["output"]> {
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject })
      this.#send({ type, id, input } as Request)
    })
  }

  #send(request: Request) {
    this.#worker.postMessage(request)
  }

  /** Nothing inside the worker can stop a document that never ends. */
  async #withTimeout<T>(work: Promise<T>): Promise<T> {
    const timer = setTimeout(() => {
      const detail = `Stopped after ${this.#timeoutMs} ms`
      this.#end(new CompilerError({ reason: "timeout", detail }))
    }, this.#timeoutMs)
    try {
      return await work
    } finally {
      clearTimeout(timer)
    }
  }

  /** Stops the worker at once, whatever it is doing. */
  #end(error: CompilerError) {
    if (this.#ended) return
    this.#ended = error
    this.#worker.terminate()
    for (const { reject } of this.#waiting.values()) reject(error)
    this.#waiting.clear()
  }
}

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })
const crash = (detail: string) => new CompilerError({ reason: "crash", detail })

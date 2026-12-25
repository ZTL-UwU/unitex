import {
  ArchiveError,
  packageLimits,
  unpack,
} from "@unitex/compiler-typst/shared"
import type { Bytes } from "@unitex/project-model"
import { initSync, TinymistLanguageServer } from "tinymist-web/pkg/tinymist.js"

import { contentOf, type FileResult } from "./file-result.ts"
import { isPicture } from "./file-kinds.ts"
import type { LanguageServer } from "./lsp.ts"
import type { Watching } from "./messages.ts"
import { packageFileIn, uriInPackage } from "./uris.ts"

/** What Tinymist wants to have. */
export interface EngineHost {
  /** Files of the project. Answer with `tinymist/fsChange`. */
  onWatch(watching: Watching): void
  /** A package such as `@preview/cetz:0.3.4`. Answer with `addPackage`. */
  onPackage(name: string): void
}

/**
 * Tinymist itself. It works in one thread and only when it is called, and it
 * must not be called from its own callbacks, so what those ask for waits.
 */
export class Engine implements LanguageServer {
  readonly #host: EngineHost
  readonly #memory: WebAssembly.Memory
  readonly #server: TinymistLanguageServer
  readonly #waiting: (() => void)[] = []
  #isBusy = false
  readonly #asked = new Set<string>()
  readonly #packages = new Map<string, ReadonlySet<string>>()

  constructor(module: WebAssembly.Module, host: EngineHost) {
    this.#host = host
    this.#memory = initSync({ module }).memory
    this.#server = new TinymistLanguageServer({
      sendEvent: (id: number) => this.#later(() => this.#server.on_event(id)),
      sendRequest: ({ id, method, params }: ServerRequest) => {
        if (method === "tinymist/fs/watch") {
          this.#later(() => this.#watch(params as Watching))
        }
        this.#later(() => this.#server.on_response({ id, result: null }))
      },
      // Logs, and problems that the compiler reports as well.
      sendNotification: () => {},
      // It remembers for good if a package does not exist, so every one does.
      // Its files come later.
      resolveFn: ({ namespace, name, version }: PackageSpec) => {
        const id = `@${namespace}/${name}:${version}`
        if (!this.#asked.has(id)) {
          this.#asked.add(id)
          this.#later(() => host.onPackage(id))
        }
        return `/untitled/:packages/${id}`
      },
    })
  }

  get memoryBytes(): number {
    return this.#memory.buffer.byteLength
  }

  async request<Answer>(method: string, params: unknown): Promise<Answer> {
    const answer: unknown = await this.#run(() =>
      this.#server.on_request(method, params)
    )
    // It answers with its errors instead of throwing them.
    if (isError(answer)) throw new Error(`${method}: ${answer.message}`)
    return answer as Answer
  }

  notify(method: string, params: unknown) {
    this.#run(() => this.#server.on_notification(method, params))
  }

  /** Null for one that cannot be had. Asks for it again after a while. */
  async addPackage(
    name: string,
    archive: Bytes | null
  ): Promise<ArchiveError["problem"] | null> {
    if (!archive) {
      this.#asked.delete(name)
      return null
    }
    let files: Map<string, Bytes>
    try {
      files = await unpack(archive, packageLimits)
    } catch (error) {
      if (error instanceof ArchiveError) return error.problem
      throw error
    }
    this.#packages.set(name, new Set(files.keys()))
    const inserts = Array.from(files, ([path, bytes]) => ({
      uri: uriInPackage(name, path),
      content: contentOf(isPicture(path) ? null : bytes),
    }))
    await this.#change(inserts)
    return null
  }

  #change(inserts: { uri: string; content: FileResult }[]) {
    const change = { inserts, removes: [], isSync: false }
    return this.request("tinymist/fsChange", change)
  }

  /** Files of packages are answered here. A build waits for each answer. */
  #watch({ inserts, removes }: Watching) {
    const missing: string[] = []
    const ofProject = inserts.filter((uri) => {
      const file = packageFileIn(uri)
      if (!file) return true
      if (!this.#packages.get(file.name)?.has(file.path)) missing.push(uri)
      return false
    })
    if (ofProject.length > 0 || removes.length > 0) {
      this.#host.onWatch({ inserts: ofProject, removes })
    }
    if (missing.length === 0) return
    const content = { type: "err", error: "Not there" } as const
    void this.#change(missing.map((uri) => ({ uri, content })))
  }

  #later(work: () => void) {
    this.#waiting.push(work)
    if (!this.#isBusy) queueMicrotask(() => this.#run(() => {}))
  }

  #run<Result>(work: () => Result): Result {
    if (this.#isBusy) throw new Error("Tinymist was called while it works")
    this.#isBusy = true
    try {
      const result = work()
      this.#isBusy = false
      while (this.#waiting.length > 0 && !this.#isBusy) {
        const next = this.#waiting.shift()!
        next()
      }
      return result
    } finally {
      this.#isBusy = false
    }
  }
}

interface ServerRequest {
  id: number
  method: string
  params: unknown
}
interface PackageSpec {
  namespace: string
  name: string
  version: string
}

const isError = (answer: unknown): answer is { message: string } =>
  typeof answer === "object" &&
  answer !== null &&
  "code" in answer &&
  "message" in answer

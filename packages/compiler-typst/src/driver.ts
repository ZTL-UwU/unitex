import {
  CompilerError,
  type BuildOptions,
  type CompileEvent,
  type CompileRequest,
  type CompilerDriver,
  type Diagnostic,
  type EngineInfo,
  type ExportResult,
  type Session,
} from "@unitex/compiler-api"
import type {
  Bytes,
  FileChange,
  FileContent,
  ProjectPath,
  ProjectSnapshot,
} from "@unitex/project-model"

import { loadAssets, type Assets } from "./assets.ts"
import { Downloads } from "./downloads.ts"
import { EventQueue } from "./event-queue.ts"
import type { BuildResult, PackageArchive } from "./messages.ts"
import { archiveName } from "./packages.ts"
import { cjkMessages, packageMessages, type PackageProblem } from "./text.ts"
import { WorkerClient } from "./worker-client.ts"

/** The version of Typst inside typst.ts 0.8.0-rc4. */
const typstVersion = "0.15.1"

const maxArchiveBytes = 32 * 2 ** 20
const maxCjkFontBytes = 64 * 2 ** 20
/** For one compile, counting those that packages import. */
const maxPackages = 100
/** How long one compile waits for downloads. They go on without it. */
const maxWaitMs = 20_000

export interface TypstDriverOptions {
  /**
   * The folder with the packages of Typst's `@preview` registry, on the page's
   * own origin. `@preview/cetz:0.3.4` is `<packagesUrl>/cetz-0.3.4.tar.gz`.
   * Without it, no package can be used.
   */
  packagesUrl?: string
  /**
   * Fonts for Chinese, Japanese and Korean, on the page's own origin. They load
   * when a project first has such text and no font of its own for it. Noto Sans
   * CJK is the one to use, because documents ask for it by name.
   */
  cjkFontUrls?: string[]
}

/** Typst in a Web Worker. The page needs the policies in policy.ts. */
export function createTypstDriver(
  options: TypstDriverOptions = {}
): CompilerDriver {
  const resources = new Resources(options)
  return {
    id: "typst-wasm",
    language: "typst",
    probe: async (): Promise<EngineInfo> => ({
      name: "typst.ts",
      version: "0.8.0-rc4",
      fingerprint: ["fonts-1", ...resources.cjkFontUrls].join(" "),
      provides: [{ language: "typst", version: typstVersion }],
      incremental: true,
      missing: [],
    }),
    async open(project, buildOptions) {
      if (project.requirement.language !== "typst") {
        throw usage("This driver only builds Typst projects")
      }
      const worker = resources.startWorker()
      await worker.ready
      return new TypstSession(project, buildOptions, resources, worker)
    },
  }
}

/** What the sessions of a driver share. */
class Resources {
  readonly packagesUrl: string | null
  readonly cjkFontUrls: string[]
  readonly downloads = new Downloads()
  #assets: Promise<Assets> | null = null

  constructor({ packagesUrl, cjkFontUrls = [] }: TypstDriverOptions) {
    this.packagesUrl = packagesUrl
      ? ownUrl(packagesUrl).replace(/\/?$/, "/")
      : null
    this.cjkFontUrls = cjkFontUrls.map(ownUrl)
  }

  assets(): Promise<Assets> {
    if (!this.#assets) {
      this.#assets = loadAssets()
      // The next session tries again.
      this.#assets.catch(() => (this.#assets = null))
    }
    return this.#assets
  }

  startWorker() {
    return new WorkerClient(this.assets())
  }
}

function ownUrl(url: string): string {
  const { protocol, host, href } = new URL(url, location.href)
  if (protocol !== location.protocol || host !== location.host) {
    throw usage(`Not on this page's origin: ${href}`)
  }
  return href
}

interface Running {
  /** Rejects when `stop` is called. */
  stopped: Promise<never>
  stop(error: CompilerError): void
}

class TypstSession implements Session {
  readonly #main: ProjectPath
  readonly #files = new Map<ProjectPath, FileContent>()
  readonly #options: BuildOptions
  readonly #resources: Resources
  #worker: WorkerClient

  #running: Running | null = null
  /** Set once only `close` works. */
  #ended: "failed" | "closed" | null = null
  #latest: {
    revision: number
    files: ReadonlyMap<ProjectPath, FileContent>
  } | null = null
  /**
   * The worker of which the viewer got every preview. If it is not the current
   * one, the next preview starts again, because a renderer that misses a change
   * crashes.
   */
  #followed: WorkerClient | null = null

  constructor(
    project: ProjectSnapshot,
    options: BuildOptions,
    resources: Resources,
    worker: WorkerClient
  ) {
    this.#main = project.requirement.main
    for (const { path, content } of project.files)
      this.#files.set(path, content)
    this.#options = options
    this.#resources = resources
    this.#worker = worker
  }

  update(changes: FileChange[]) {
    this.#checkUsable()
    for (const change of changes) {
      if (change.type === "write") this.#files.set(change.path, change.content)
      else this.#files.delete(change.path)
    }
  }

  compile(request: CompileRequest): AsyncIterable<CompileEvent> {
    const running = this.#start()
    const { revision } = request
    const files = new Map(this.#files)
    this.#latest = { revision, files }
    const worker = this.#worker
    const full = request.fullPreview === true || this.#followed !== worker

    const events = new EventQueue()
    let stage: string | null = null
    const onStage = (next: "loading" | "running") => {
      if (next !== stage) events.push({ type: "progress", stage: next })
      stage = next
    }
    this.#finish(running, this.#build(files, "vector", full, onStage)).then(
      ({ diagnostics, data, full, milliseconds, memoryBytes }) => {
        const memory = Math.round(memoryBytes / 2 ** 20)
        const text = `Built in ${Math.round(milliseconds)} ms, using ${memory} MiB\n`
        events.push({ type: "log", text })
        events.push({ type: "diagnostics", items: diagnostics })
        if (data) {
          this.#followed = null
          const output = { kind: "typst-vector", full, data } as const
          events.push({ type: "preview", revision, output })
        }
        events.push({ type: "done", revision, ok: !hasError(diagnostics) })
      },
      ({ failure }: CompilerError) =>
        events.push(
          failure
            ? { type: "failed", revision, ...failure }
            : { type: "cancelled", revision }
        )
    )
    return this.#deliver(events, worker)
  }

  async export(): Promise<ExportResult> {
    this.#checkUsable()
    if (!this.#latest) throw usage("Nothing was compiled yet")
    const running = this.#start()
    const { revision, files } = this.#latest
    const { diagnostics, data } = await this.#finish(
      running,
      this.#build(files, "pdf", false, () => {})
    )
    return { revision, data, diagnostics }
  }

  cancel() {
    this.#running?.stop(cancelled())
  }

  async close() {
    this.#ended = "closed"
    this.#running?.stop(cancelled())
    this.#worker.end(cancelled())
  }

  async *#deliver(
    events: EventQueue,
    worker: WorkerClient
  ): AsyncGenerator<CompileEvent> {
    for await (const event of events) {
      if (event.type === "preview") this.#followed = worker
      yield event
    }
  }

  #checkUsable() {
    if (this.#ended) throw usage(`The session has ${this.#ended}`)
  }

  #start(): Running {
    this.#checkUsable()
    if (this.#running) throw usage("Another compile or export is running")
    const worker = this.#worker
    let reject!: (error: CompilerError) => void
    const stopped = new Promise<never>((_, rejector) => (reject = rejector))
    const stop = (error: CompilerError) => {
      worker.end(error)
      reject(error)
    }
    return (this.#running = { stopped, stop })
  }

  /** Waits for the work, unless it is stopped or takes too long. */
  async #finish<T>(running: Running, work: Promise<T>): Promise<T> {
    const { timeoutMs } = this.#options
    const timer = setTimeout(() => {
      const detail = `Stopped after ${timeoutMs} ms`
      running.stop(new CompilerError({ reason: "timeout", detail }))
    }, timeoutMs)
    try {
      return await Promise.race([running.stopped, work])
    } catch (reason) {
      const error =
        reason instanceof CompilerError
          ? reason
          : new CompilerError({ reason: "crash", detail: String(reason) })
      this.#worker.end(error)
      if (error.failure) this.#ended ??= "failed"
      if (!this.#ended) {
        // Right away, so that the next compile does not have to wait for it.
        this.#worker = this.#resources.startWorker()
      }
      throw error
    } finally {
      clearTimeout(timer)
      this.#running = null
    }
  }

  /** Builds, and gets the fonts and packages that turn out to be missing. */
  async #build(
    files: ReadonlyMap<ProjectPath, FileContent>,
    output: "vector" | "pdf",
    full: boolean,
    onStage: (stage: "loading" | "running") => void
  ): Promise<BuildResult & { full: boolean }> {
    const worker = this.#worker
    // At most half the time, so that there is some left to build.
    const wait = AbortSignal.timeout(
      Math.min(maxWaitMs, this.#options.timeoutMs / 2)
    )
    onStage("loading")
    await worker.ready
    const problems = new Map<string, PackageProblem>()
    const tried = new Set<string>()
    let cjkProblem: "slow" | "unreachable" | null = null
    for (;;) {
      onStage("running")
      const changes = changesBetween(worker.files, files)
      worker.files = files
      const main = this.#main
      const result = await worker.call<"build">({
        type: "build",
        changes,
        main,
        output,
        full,
      })
      const missing = result.diagnostics
        .flatMap(({ missing }) =>
          missing?.kind === "package" ? [missing.name] : []
        )
        .filter((name) => !tried.has(name))
      if (missing.length > 0) {
        onStage("loading")
        const added = await this.#addPackages(
          worker,
          new Set(missing),
          tried,
          problems,
          wait
        )
        if (added) continue
      }
      if (
        this.#resources.cjkFontUrls.length > 0 &&
        !worker.hasCjkFonts &&
        !cjkProblem &&
        result.diagnostics.some(isAboutFont)
      ) {
        onStage("loading")
        cjkProblem = await this.#addCjkFonts(worker, wait)
        if (!cjkProblem) {
          // The viewer never gets the preview of this build.
          full ||= result.data !== null
          continue
        }
      }
      if (worker.memory.hasGrown(result.memoryBytes)) {
        worker.end(cancelled())
        this.#worker = this.#resources.startWorker()
      }
      const diagnostics = result.diagnostics.map((item) => {
        const name = item.missing?.name
        const problem = name && problems.get(name)
        return problem
          ? { ...item, message: packageMessages[problem](name) }
          : item
      })
      if (cjkProblem) {
        // An error, so that no one takes pages without their text for the
        // result. The last one is at the text itself, if there is any.
        const item = diagnostics.findLast(isAboutFont)!
        item.severity = "error"
        item.message = cjkMessages[cjkProblem]
      }
      return { ...result, full, diagnostics }
    }
  }

  /** Returns whether another build could go further. */
  async #addPackages(
    worker: WorkerClient,
    names: Set<string>,
    tried: Set<string>,
    problems: Map<string, PackageProblem>,
    wait: AbortSignal
  ): Promise<boolean> {
    const { packagesUrl, downloads } = this.#resources
    const archives: PackageArchive[] = []
    await Promise.all(
      Array.from(names, async (name) => {
        tried.add(name)
        const file = archiveName(name)
        if (!file || !packagesUrl) problems.set(name, "unsupported")
        else if (tried.size > maxPackages) problems.set(name, "too-many")
        else {
          const download = await orSlow(
            downloads.get(packagesUrl + file, maxArchiveBytes),
            wait
          )
          if (download.ok) archives.push({ name, data: download.data })
          else problems.set(name, download.problem)
        }
      })
    )
    if (archives.length === 0) return false
    const refused = await worker.call<"packages">({
      type: "packages",
      archives,
    })
    for (const { name, problem } of refused) problems.set(name, problem)
    return refused.length < archives.length
  }

  /** Returns what went wrong, if anything. */
  async #addCjkFonts(
    worker: WorkerClient,
    wait: AbortSignal
  ): Promise<"slow" | "unreachable" | null> {
    const { cjkFontUrls, downloads } = this.#resources
    const loaded = await Promise.all(
      cjkFontUrls.map((url) =>
        orSlow(downloads.get(url, maxCjkFontBytes), wait)
      )
    )
    const fonts: Bytes[] = []
    for (const download of loaded) {
      if (!download.ok) {
        return download.problem === "slow" ? "slow" : "unreachable"
      }
      fonts.push(download.data)
    }
    await worker.call<"fonts">({ type: "fonts", fonts })
    worker.hasCjkFonts = true
    return null
  }
}

/** The changes that turn one set of files into another. */
function changesBetween(
  before: ReadonlyMap<ProjectPath, FileContent>,
  after: ReadonlyMap<ProjectPath, FileContent>
): FileChange[] {
  const changes: FileChange[] = []
  for (const path of before.keys()) {
    if (!after.has(path)) changes.push({ type: "delete", path })
  }
  for (const [path, content] of after) {
    if (before.get(path) !== content) {
      changes.push({ type: "write", path, content })
    }
  }
  return changes
}

/** Stops waiting, but not the download. */
function orSlow<T>(
  download: Promise<T>,
  wait: AbortSignal
): Promise<T | { ok: false; problem: "slow" }> {
  const slow = { ok: false, problem: "slow" } as const
  const waited = new Promise<typeof slow>((resolve) => {
    if (wait.aborted) resolve(slow)
    else wait.addEventListener("abort", () => resolve(slow), { once: true })
  })
  return Promise.race([download, waited])
}

/** The CJK fonts are the only ones that can be loaded. */
const isAboutFont = ({ missing }: Diagnostic) => missing?.kind === "font"

const hasError = (items: Diagnostic[]) =>
  items.some(({ severity }) => severity === "error")

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })

const cancelled = () =>
  new CompilerError({ reason: "cancelled", detail: "Stopped" })

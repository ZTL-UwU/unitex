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
import type { FileChange } from "@unitex/project-model"

import { started, type Program, type Result } from "./program.ts"
import * as text from "./text.ts"
import { loadAhead, objectsAhead, type Ahead } from "./ahead.ts"
import { assetUrls } from "./assets.ts"
import { EventQueue } from "./event-queue.ts"
import { AwakeClock, patienceFor, Watch } from "./heartbeat.ts"
import type {
  CallName,
  Calls,
  OpenInput,
  Request,
  Response,
  Setup,
} from "./messages.ts"
import { engineVersion, texliveVersion } from "./pinned.ts"
import { openFolder, type SessionFolder } from "./storage.ts"

export interface RtexDriverOptions {
  /**
   * The folder with the files of TeX Live, on the page's own origin: see
   * `texliveFile` in `@unitex/server-api`. Without them, nothing can be built.
   */
  texliveUrl: string
}

/** Seconds for BibTeX or MakeIndex, and before that for its download. */
const programLimit = 5
const loadLimit = 20

/** realtime-tex with LuaTeX in Web Workers. They need the policy in policy.ts. */
export function createRtexDriver({
  texliveUrl,
}: RtexDriverOptions): CompilerDriver {
  const texlive = { url: ownUrl(texliveUrl), version: texliveVersion }
  /** Only an answer that the files are there stays true. */
  let isThere = false
  const missing = async (): Promise<EngineInfo["missing"]> => {
    isThere ||= await hasFiles(texlive.url + texlive.version)
    return isThere ? [] : [{ kind: "toolchain", name: "TeX Live" }]
  }
  return {
    id: "rtex",
    language: "latex",
    probe: async (): Promise<EngineInfo> => ({
      name: "realtime-tex",
      version: engineVersion,
      fingerprint: texliveVersion,
      provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
      incremental: true,
      missing: await missing(),
    }),
    async open({ requirement, files }, options) {
      if (requirement.language !== "latex") {
        throw usage("This driver only builds LaTeX projects")
      }
      const lacks = await missing()
      if (lacks.length > 0) {
        const detail = "The server has no TeX Live files for this engine"
        throw new CompilerError({ reason: "missing", detail, missing: lacks })
      }
      const contents = new Map(
        files.map(({ path, content }) => [path, content])
      )
      const ahead = loadAhead(
        newWorker,
        texlive.url,
        objectsAhead(contents, requirement.main)
      )
      let session: RtexProxy
      try {
        session = new RtexProxy(await openFolder(), texlive, options, ahead)
      } catch (error) {
        ahead.stop()
        throw error
      }
      await session.open(contents, requirement.main)
      ahead.opened()
      return session
    },
  }
}

/** Without a connection it says yes, because the browser may have them. */
async function hasFiles(url: string): Promise<boolean> {
  try {
    const response = await fetch(url)
    // A server may answer with its own page if it has no such file.
    const isPage = (await response.text()).trimStart().startsWith("<")
    return response.status !== 404 && !isPage
  } catch {
    return true
  }
}

function ownUrl(url: string): string {
  const { protocol, host, href } = new URL(url, location.href)
  if (protocol !== location.protocol || host !== location.host) {
    throw usage(`Not on this page's origin: ${href}`)
  }
  return href
}

interface Waiting {
  resolve(output: never): void
  reject(error: CompilerError): void
}

const newWorker = () =>
  new Worker(new URL("./rtex-worker.ts", import.meta.url), { type: "module" })

/** The session is in the workers. This side ends them when it takes too long. */
class RtexProxy implements Session {
  readonly #folder: SessionFolder | null
  readonly #worker: Worker
  #passes!: Worker
  #stopProgram: (() => void) | undefined
  #passesCount = 0
  readonly #texlive: Setup["texlive"]
  readonly #watch: Watch
  readonly #timeoutMs: number
  readonly #ahead: Ahead
  readonly #waiting = new Map<number, Waiting>()
  #nextId = 0
  #events: EventQueue | null = null
  #isBusy = false
  #hasCompiled = false
  /** Set once only `close` works. */
  #ended: CompilerError | null = null
  #isClosed = false
  #removed: Promise<void> | null = null

  constructor(
    folder: SessionFolder | null,
    texlive: Setup["texlive"],
    { timeoutMs }: BuildOptions,
    ahead: Ahead
  ) {
    this.#ahead = ahead
    this.#folder = folder
    this.#timeoutMs = timeoutMs
    this.#watch = new Watch(patienceFor(timeoutMs))
    this.#texlive = texlive
    this.#worker = this.#start("session", this.#startPasses(), "session")
    this.#worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if (data.type === "beat") return this.#watch.hear(data.beat)
      if (data.type === "stuck") return this.#replacePasses()
      if (data.type === "event") return this.#events?.push(data.event)
      if (data.id === null) {
        if (data.type === "error") this.#end(new CompilerError(data.error))
        return
      }
      const waiting = this.#waiting.get(data.id)
      this.#waiting.delete(data.id)
      if (data.type === "reply") waiting?.resolve(data.output as never)
      else waiting?.reject(new CompilerError(data.error))
    }
  }

  #start(role: Setup["role"], port: MessagePort, prefix: string): Worker {
    const worker = newWorker()
    worker.onerror = ({ message }) =>
      // Empty if the script itself could not be loaded.
      this.#end(crash(message || "The LaTeX worker could not start"))
    const { port1, port2 } = new MessageChannel()
    const setup: Setup = {
      role,
      port,
      ahead: port2,
      urls: assetUrls(),
      texlive: this.#texlive,
      folder: this.#folder?.path ?? null,
      prefix,
    }
    worker.postMessage(setup, [port, port2])
    const { index, start } = this.#ahead
    void index.then(() => port1.postMessage("index"))
    void start.then(() => port1.postMessage("start"))
    return worker
  }

  /** Starts the worker for the full runs, and gives the way to it. */
  #startPasses(): MessagePort {
    const { port1, port2 } = new MessageChannel()
    const prefix = `passes${++this.#passesCount}`
    this.#passes = this.#start("passes", port2, prefix)
    this.#passes.onmessage = ({
      data,
      ports,
      target: eventTarget,
    }: MessageEvent<Program["name"]>) => {
      const [input, reply] = ports
      if (this.#ended || this.#passes !== eventTarget) {
        input!.close()
        reply!.close()
        return
      }
      const worker = newWorker()
      const finish = (result: Result) => {
        clearTimeout(timer)
        // A message may still be on its way.
        worker.onmessage = worker.onerror = null
        worker.terminate()
        reply!.postMessage(result)
        reply!.close()
        this.#stopProgram = undefined
      }
      const giveUp = () => finish({ error: text.unreachable })
      let timer = setTimeout(giveUp, loadLimit * 1000)
      this.#stopProgram = () => finish({ error: text.programStopped(data) })
      // Its script did not load.
      worker.onerror = giveUp
      worker.onmessage = ({
        data: message,
      }: MessageEvent<Result | typeof started>) => {
        if (message !== started) return finish(message)
        clearTimeout(timer)
        const error = text.programTimeout(data, programLimit)
        timer = setTimeout(() => finish({ error }), programLimit * 1000)
        worker.onerror = this.#stopProgram!
      }
      worker.postMessage({ role: "program", url: assetUrls()[data] }, [input!])
    }
    return port1
  }

  /** An engine there does not end by itself. */
  #replacePasses() {
    if (this.#ended) return
    this.#stopProgram?.()
    this.#passes.terminate()
    void this.#folder?.removeFiles(`passes${this.#passesCount}`)
    const port = this.#startPasses()
    this.#worker.postMessage({ type: "passes", port } satisfies Request, [port])
  }

  async open(files: OpenInput["files"], main: OpenInput["main"]) {
    const input = { files, main, timeoutMs: this.#timeoutMs }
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
    this.#begin()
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
    this.#begin()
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
    this.#stopProgram?.()
    if (this.#isBusy && !this.#ended) this.#send({ type: "cancel" })
  }

  async close() {
    this.#isClosed = true
    const detail = "The session was closed"
    this.#end(new CompilerError({ reason: "cancelled", detail }))
    await this.#removed
  }

  sourceToPage = (location: SourceLocation) =>
    this.#ask("sourceToPage", location)
  pageToSource = (location: PageLocation) => this.#ask("pageToSource", location)
  commands = () => this.#ask("commands", null)

  async #ask<Name extends CallName>(name: Name, input: Calls[Name]["input"]) {
    this.#checkUsable()
    return this.#call(name, input)
  }

  #checkUsable() {
    if (this.#isClosed) throw usage("The session is closed")
    if (this.#ended) throw usage("The session has failed")
  }

  #begin() {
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

  /** For whatever the workers do not end by themselves. */
  async #withTimeout<T>(work: Promise<T>): Promise<T> {
    const clock = new AwakeClock(2000)
    const check = setInterval(() => {
      if (clock.now() >= this.#timeoutMs) {
        const detail = `Stopped after ${this.#timeoutMs} ms`
        this.#end(new CompilerError({ reason: "timeout", detail }))
      }
      // An engine for single paragraphs that does not end by itself.
      if (!this.#watch.isStuck) return
      const detail = `Nothing happened for ${this.#watch.patience} seconds`
      this.#end(new CompilerError({ reason: "timeout", detail }))
    }, 1000)
    try {
      return await work
    } finally {
      clearInterval(check)
    }
  }

  /** Stops the workers at once, whatever they are doing. */
  #end(error: CompilerError) {
    if (this.#ended) return
    this.#ended = error
    this.#ahead.stop()
    this.#worker.terminate()
    this.#stopProgram?.()
    this.#passes.terminate()
    for (const { reject } of this.#waiting.values()) reject(error)
    this.#waiting.clear()
    this.#removed = this.#folder?.remove() ?? Promise.resolve()
  }
}

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })
const crash = (detail: string) => new CompilerError({ reason: "crash", detail })

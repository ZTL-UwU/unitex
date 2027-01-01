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
import {
  missingFormat,
  type CallName,
  type Calls,
  type OpenInput,
  type Request,
  type Response,
  type Setup,
} from "./messages.ts"
import { engineVersion, formatHash, texliveVersion } from "./pinned.ts"
import { StopSignal } from "./stop-signal.ts"
import { cleanCheckpointFiles } from "./storage.ts"

export interface TexDriverOptions {
  /**
   * The folder with the files of TeX Live, on the page's own origin: see
   * `texliveFile` in `@unitex/server-api`. The format of LuaLaTeX for this engine
   * is beside them, under `formatHash`. Without all of these, nothing can be built.
   */
  texliveUrl: string
}

/** Seconds for BibTeX or MakeIndex, and before that for its download. */
const programLimit = 5
const loadLimit = 20
/** For whether the format is there by now. The other engines wait for it. */
const formatLimit = 3

/** Our own LuaTeX in a Web Worker, which needs the policy in policy.ts. */
export function createTexDriver({
  texliveUrl,
}: TexDriverOptions): CompilerDriver {
  const texlive = { url: ownUrl(texliveUrl), version: texliveVersion }
  const format = texlive.url + formatHash
  /** Only an answer that the files are there stays true. */
  let isThere = false
  const missing = async (): Promise<EngineInfo["missing"]> => {
    isThere ||= await hasFiles(texlive.url + texlive.version)
    return isThere ? [] : [{ kind: "toolchain", name: "TeX Live" }]
  }
  /**
   * Known once a project was opened. Nobody asks for the format before that,
   * because most people use another engine and would wait for the answer.
   */
  let lacksFormat = false
  const missingNow = async () => {
    if (lacksFormat) lacksFormat = !(await hasFormat(format))
    return lacksFormat ? [missingFormat] : missing()
  }
  return {
    id: "tex",
    language: "latex",
    probe: async (): Promise<EngineInfo> => ({
      name: "LuaLaTeX",
      version: engineVersion,
      fingerprint: `${texliveVersion} ${formatHash}`,
      provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
      incremental: true,
      missing: await missingNow(),
    }),
    async open({ requirement, files }, options) {
      if (requirement.language !== "latex") {
        throw usage("This driver only builds LaTeX projects")
      }
      const lacks = await missing()
      if (lacks.length > 0) {
        const detail = "The server lacks files for this engine"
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
      let session: TexProxy
      try {
        session = new TexProxy(texlive, format, options, ahead)
      } catch (error) {
        ahead.stop()
        throw error
      }
      try {
        await session.open(contents, requirement.main)
        lacksFormat = false
      } catch (error) {
        const { failure } = error as CompilerError
        lacksFormat ||=
          failure?.reason === "missing" &&
          failure.missing.some(({ name }) => name === missingFormat.name)
        throw error
      }
      ahead.opened()
      return session
    },
  }
}

/**
 * Without a connection it says yes, because the browser may have the files. It
 * reads the whole answer, which is what makes the browser keep it.
 */
async function hasFiles(url: string): Promise<boolean> {
  try {
    const response = await fetch(url)
    const text = await response.text()
    return response.status !== 404 && !isPage(text)
  } catch {
    return true
  }
}

/** Loads no more than the start of its 6 MB. */
async function hasFormat(url: string): Promise<boolean> {
  const signal = AbortSignal.timeout(formatLimit * 1000)
  try {
    const response = await fetch(url, { cache: "no-store", signal })
    const reader = response.body!.getReader()
    const { value } = await reader.read()
    void reader.cancel()
    return response.ok && !isPage(new TextDecoder().decode(value))
  } catch {
    return false
  }
}

/** A server may answer with its own page if it has no such file. */
const isPage = (text: string) => text.trimStart().startsWith("<")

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
  new Worker(new URL("./tex-worker.ts", import.meta.url), { type: "module" })

/** The session is in the worker. This side ends it when it takes too long. */
class TexProxy implements Session {
  readonly #worker: Worker
  #stopProgram: (() => void) | undefined
  readonly #watch: Watch
  readonly #timeoutMs: number
  readonly #ahead: Ahead
  readonly #signal = new StopSignal()
  readonly #waiting = new Map<number, Waiting>()
  #nextId = 0
  #events: EventQueue | null = null
  #isBusy = false
  #hasCompiled = false
  /** Set once only `close` works. */
  #ended: CompilerError | null = null
  #isClosed = false

  constructor(
    texlive: Setup["texlive"],
    format: string,
    { timeoutMs }: BuildOptions,
    ahead: Ahead
  ) {
    this.#ahead = ahead
    this.#timeoutMs = timeoutMs
    this.#watch = new Watch(patienceFor(timeoutMs))
    const worker = (this.#worker = newWorker())
    worker.onerror = ({ message }) =>
      // Empty if the script itself could not be loaded.
      this.#end(crash(message || "The LaTeX worker could not start"))
    worker.onmessage = ({ data, ports }: MessageEvent<Response>) => {
      if (data.type === "beat") return this.#watch.hear(data.beat)
      if (data.type === "program") return this.#run(data.name, ports)
      if (data.type === "event") return this.#events?.push(data.event)
      const waiting = this.#waiting.get(data.id)
      this.#waiting.delete(data.id)
      if (data.type === "reply") waiting?.resolve(data.output as never)
      else waiting?.reject(new CompilerError(data.error))
    }
    const { port1, port2 } = new MessageChannel()
    const urls = assetUrls()
    const setup: Setup = {
      role: "session",
      ahead: port2,
      urls,
      texlive,
      format,
    }
    worker.postMessage(setup, [port2])
    void ahead.index.then(() => port1.postMessage("index"))
    void ahead.start.then(() => port1.postMessage("start"))
  }

  /** BibTeX and MakeIndex each have a worker that can be ended at any time. */
  #run(name: Program["name"], [input, reply]: readonly MessagePort[]) {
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
    this.#stopProgram = () => finish({ error: text.programStopped(name) })
    // Its script did not load.
    worker.onerror = giveUp
    worker.onmessage = ({ data }: MessageEvent<Result | typeof started>) => {
      if (data !== started) return finish(data)
      clearTimeout(timer)
      const error = text.programTimeout(name, programLimit)
      timer = setTimeout(() => finish({ error }), programLimit * 1000)
      worker.onerror = this.#stopProgram!
    }
    worker.postMessage({ role: "program", url: assetUrls()[name] }, [input!])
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
    const input = { request, signal: this.#signal.arm() }
    this.#withTimeout(this.#call("compile", input)).catch(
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
    const signal = this.#signal.arm()
    try {
      return await this.#withTimeout(this.#call("export", { signal }))
    } catch (error) {
      if ((error as CompilerError).failure) this.#end(error as CompilerError)
      throw error
    } finally {
      this.#isBusy = false
    }
  }

  cancel() {
    if (!this.#isBusy || this.#ended) return
    this.#send({ type: "cancel" })
    this.#signal.clear()
    this.#stopProgram?.()
  }

  async close() {
    this.#isClosed = true
    const detail = "The session was closed"
    this.#end(new CompilerError({ reason: "cancelled", detail }))
  }

  async prepare(location: SourceLocation) {
    if (!this.#isBusy) await this.#ask("prepare", location)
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

  /** For whatever the worker does not end by itself. */
  async #withTimeout<T>(work: Promise<T>): Promise<T> {
    const clock = new AwakeClock(2000)
    const check = setInterval(() => {
      if (clock.now() >= this.#timeoutMs) {
        const detail = `Stopped after ${this.#timeoutMs} ms`
        this.#end(new CompilerError({ reason: "timeout", detail }))
      }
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

  /** Stops the worker at once, whatever it is doing. */
  #end(error: CompilerError) {
    if (this.#ended) return
    this.#ended = error
    this.#ahead.stop()
    this.#worker.terminate()
    this.#signal.clear()
    this.#stopProgram?.()
    for (const { reject } of this.#waiting.values()) reject(error)
    this.#waiting.clear()
    // The browser lets go of the worker's file only some time after this.
    for (const ms of [1000, 10_000])
      setTimeout(() => void cleanCheckpointFiles(), ms)
  }
}

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })
const crash = (detail: string) => new CompilerError({ reason: "crash", detail })

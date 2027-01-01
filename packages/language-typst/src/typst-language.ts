import {
  archiveName,
  compileModule,
  Downloads,
  load,
  MemoryWatch,
  knownFolder,
  packageLimits,
} from "@unitex/compiler-typst/shared"
import type {
  FileText,
  LanguageService,
  TextPlace,
} from "@unitex/editor/services"
import type { BlobStore, ContentHash, Project } from "@unitex/project-model"
import wasmUrl from "tinymist-web/pkg/tinymist_bg.wasm?url"

import { isFont } from "./file-kinds.ts"
import { fontFamilies } from "./font-names.ts"
import type {
  CompletionItem,
  CompletionList,
  Hover,
  LspTextEdit,
  SignatureHelp,
} from "./lsp.ts"
import { Place } from "./place.ts"
import { withEdits } from "./positions.ts"
import { ProjectFiles } from "./project-files.ts"
import { initialize } from "./session.ts"
import { isInFont, suggestFonts, suggestPaths } from "./suggest-files.ts"
import { callOf, completionsOf, explanationOf } from "./translate.ts"
import { uriOf } from "./uris.ts"
import {
  WorkerClient,
  type BrowserServer,
  type ServerHost,
} from "./worker-client.ts"

export interface TypstLanguageOptions {
  project: Project
  blobs: BlobStore
  /**
   * The folder with the packages of Typst's `@preview` registry, on the page's
   * own origin, as for the compiler. Without it, no package is completed.
   */
  packagesUrl?: string
  /** For tests. */
  startServer?: (host: ServerHost) => Promise<BrowserServer>
}

export interface TypstLanguage extends LanguageService {
  /**
   * Downloads Tinymist, 32 MB, and starts it. Questions from before wait for
   * it. Calling it again does nothing. Formatting a file starts it as well.
   */
  start(): void
  dispose(): void
}

/** The fonts that Typst has in our apps, without the project's own. */
const shippedFonts = [
  "DejaVu Sans Mono",
  "Libertinus Serif",
  "New Computer Modern",
  "New Computer Modern Math",
]

/** So that a pause in typing is enough to be up to date. */
const idleMs = 300
/** Longer than any answer. A document can make it work forever. */
const answerMs = 20_000
/** The first build, with packages, happens before the start ends. */
const startMs = 60_000
const retryMs = 2_000

export function createTypstLanguage(
  options: TypstLanguageOptions
): TypstLanguage {
  const language = new Language(options)
  return {
    language: "typst",
    triggers: '#@.<(,:"/',
    complete: (at, signal) => language.complete(at, signal),
    explain: (at, signal) => language.explain(at, signal),
    callTriggers: "(,",
    describeCall: (at, signal) => language.describeCall(at, signal),
    format: (file, signal) => language.format(file, signal),
    start: () => language.start(),
    dispose: () => language.dispose(),
  }
}

/** One server, with the files that it has. */
interface Session {
  server: BrowserServer
  files: ProjectFiles
}

class Language {
  readonly #project: Project
  readonly #blobs: BlobStore
  readonly #startServer: (host: ServerHost) => Promise<BrowserServer>
  readonly #packagesUrl: string | null
  readonly #downloads = new Downloads()
  readonly #families = new Map<ContentHash, Promise<string[]>>()

  readonly #started: Promise<void>
  readonly #letAsk: () => void
  #isStarted = false
  #isDisposed = false
  /** The one that works or is being opened. Null once it is given up. */
  #session: Promise<Session | null> = Promise.resolve(null)
  #current: Session | null = null
  #restarts = 1
  #isGivenUp = false
  #memory = new MemoryWatch()
  readonly #stopFollowing: () => void
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  /** The server does one thing at a time, so the next question waits here. */
  #lastTurn: Promise<unknown> = Promise.resolve()

  constructor(options: TypstLanguageOptions) {
    const { project, blobs, packagesUrl, startServer = startWorker } = options
    this.#project = project
    this.#blobs = blobs
    this.#startServer = startServer
    this.#packagesUrl = packagesUrl ? knownFolder(packagesUrl) : null
    let letAsk = () => {}
    this.#started = new Promise((resolve) => (letAsk = resolve))
    this.#letAsk = () => letAsk()
    this.#stopFollowing = project.onChange(() => this.#syncSoon())
  }

  start() {
    if (this.#isStarted || this.#isDisposed) return
    this.#isStarted = true
    this.#session = this.#open()
    this.#letAsk()
  }

  dispose() {
    this.#isDisposed = true
    this.#stopFollowing()
    clearTimeout(this.#idleTimer)
    this.#current?.server.close()
    this.#current = null
    this.#session = Promise.resolve(null)
    this.#letAsk()
  }

  // ---- Questions ----

  async complete(at: TextPlace, signal: AbortSignal) {
    // First, because the text goes on changing.
    const place = new Place(at)
    const own = isInFont(at)
      ? suggestFonts(at, [...shippedFonts, ...(await this.#projectFonts())])
      : suggestPaths(at, this.#project)
    if (own?.inside) return own
    const answer = await this.#ask<CompletionList | CompletionItem[] | null>(
      "completion",
      at,
      place,
      signal,
      // As if someone had asked for it, which Tinymist never answers with less.
      { context: { triggerKind: 1 } }
    )
    const completions = completionsOf(answer, place)
    if (!own || !completions) return completions ?? own
    // The files that Tinymist knows are texts, whatever the function takes.
    const others = completions.items.filter(({ kind }) => kind !== "file")
    return { ...completions, items: [...own.items, ...others] }
  }

  async explain(at: TextPlace, signal: AbortSignal) {
    const place = new Place(at)
    const answer = await this.#ask<Hover | null>("hover", at, place, signal)
    return explanationOf(answer, place)
  }

  async describeCall(at: TextPlace, signal: AbortSignal) {
    const place = new Place(at)
    const answer = await this.#ask<SignatureHelp | null>(
      "signatureHelp",
      at,
      place,
      signal,
      // Inside of a string, Tinymist does not see the call around it.
      { position: place.behindString }
    )
    return callOf(answer)
  }

  /** Also in a project that LaTeX builds. It only needs the one file. */
  async format(file: FileText, signal: AbortSignal): Promise<string | null> {
    this.start()
    this.#tryAgain()
    const result = await this.#request<LspTextEdit[] | null>(
      "formatting",
      file,
      { options: { tabSize: 2, insertSpaces: true } },
      signal
    )
    if (!result) throw new Error("Tinymist is not there")
    // It formats nothing that it cannot read.
    return result.answer ? withEdits(file.text, result.answer) : null
  }

  /** Null if there is no answer or nobody waits for it. */
  async #ask<Answer>(
    question: string,
    { path }: TextPlace,
    { text, position }: Place,
    signal: AbortSignal,
    more: object = {}
  ): Promise<Answer | null> {
    // Nobody starts it for a project that LaTeX builds.
    if (this.#project.view.target?.language === "latex") return null
    const params = { position, ...more }
    const result = await this.#request<Answer>(
      question,
      { path, text },
      params,
      signal
    )
    return result && result.answer
  }

  /** Null if it was not asked. */
  #request<Answer>(
    question: string,
    { path, text }: FileText,
    params: object,
    signal: AbortSignal
  ): Promise<{ answer: Answer } | null> {
    const turn = this.#lastTurn.then(async () => {
      await this.#started
      const session = await this.#session
      const file = this.#project.fileAt(path)
      if (!session || !file || signal.aborted) return null
      const { server, files } = session
      files.sync({ path, text })
      // Someone typed on while the question waited.
      if (this.#project.textOf(file.id) !== text) this.#syncSoon()
      const answer = await this.#inTime(
        session,
        server.request<Answer>(`textDocument/${question}`, {
          textDocument: { uri: uriOf(path) },
          ...params,
        })
      )
      if (this.#memory.hasGrown(server.memoryBytes)) this.#replace(session)
      return { answer }
    })
    this.#lastTurn = turn.catch(() => {})
    return turn
  }

  // ---- The server ----

  async #open(): Promise<Session | null> {
    while (!this.#isDisposed) {
      try {
        const session = await this.#openOnce()
        if (!this.#isDisposed) return (this.#current = session)
        session.server.close()
      } catch (error) {
        if (!this.#mayRestart(error)) break
        // Perhaps the connection comes back.
        await new Promise((resolve) => setTimeout(resolve, retryMs))
      }
    }
    return null
  }

  async #openOnce(): Promise<Session> {
    this.#memory = new MemoryWatch()
    const server = await this.#startServer({
      onWatch: (watching) => files.watch(watching),
      onPackage: (name) => void this.#getPackage(name, server),
      onCrash: (detail) => {
        // Until it is open, `#open` notices by itself.
        if (this.#current?.server === server) this.#crashed(detail)
      },
    })
    const files = new ProjectFiles(this.#project, this.#blobs, server)
    try {
      const opening = initialize(server).then(() => files.open())
      await inTime(opening, startMs)
      return { server, files }
    } catch (error) {
      server.close()
      throw error
    }
  }

  #crashed(reason: unknown) {
    this.#current = null
    this.#session = this.#mayRestart(reason)
      ? this.#open()
      : Promise.resolve(null)
  }

  /** Someone asked for it, and perhaps the connection is back. */
  #tryAgain() {
    if (!this.#isGivenUp || this.#isDisposed) return
    this.#isGivenUp = false
    this.#restarts = 1
    this.#session = this.#open()
  }

  /** The editor goes on without it if this happens again. */
  #mayRestart(reason: unknown): boolean {
    if (this.#isDisposed) return false
    const goesOn = this.#restarts-- > 0
    this.#isGivenUp = !goesOn
    const next = goesOn ? "It starts again." : "There is no completion now."
    console.warn(`Tinymist failed. ${next}`, reason)
    return goesOn
  }

  /** Ends a server that uses too much memory, and starts a new one. */
  #replace({ server }: Session) {
    if (this.#current?.server !== server) return
    this.#current = null
    server.close()
    this.#session = this.#open()
  }

  async #inTime<Answer>(
    { server }: Session,
    answer: Promise<Answer>
  ): Promise<Answer> {
    try {
      return await inTime(answer, answerMs)
    } catch (error) {
      if (error instanceof TooSlow && this.#current?.server === server) {
        server.close()
        this.#crashed(error)
      }
      throw error
    }
  }

  // ---- Files ----

  #syncSoon() {
    if (!this.#current) return
    clearTimeout(this.#idleTimer)
    this.#idleTimer = setTimeout(() => this.#current?.files.sync(), idleMs)
  }

  async #getPackage(name: string, server: BrowserServer) {
    const file = archiveName(name)
    // Not one that the registry has, so there is no point in asking again.
    if (!file || !this.#packagesUrl) return
    const download = await this.#downloads.get(
      this.#packagesUrl + file,
      packageLimits.archiveBytes
    )
    server.addPackage(name, download.ok ? download.data : null)
  }

  async #projectFonts(): Promise<string[]> {
    const names = this.#project.view.files.map((file) => {
      if (file.kind !== "binary" || !isFont(file.path)) return []
      const { hash } = file.blob
      let known = this.#families.get(hash)
      if (!known) {
        known = this.#blobs.get(hash).then(
          (bytes) => (bytes ? fontFamilies(bytes) : []),
          () => []
        )
        this.#families.set(hash, known)
      }
      return known
    })
    const known = new Set((await Promise.all(names)).flat())
    return [...known].filter((name) => !shippedFonts.includes(name))
  }
}

class TooSlow extends Error {}

async function inTime<Answer>(
  work: Promise<Answer>,
  milliseconds: number
): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TooSlow(`No answer after ${milliseconds} ms`)),
      milliseconds
    )
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Compiled once for all projects. */
let module: Promise<WebAssembly.Module> | null = null

async function startWorker(host: ServerHost): Promise<BrowserServer> {
  if (!module) {
    // The preview and what someone opens are more urgent than 32 MB of this.
    module = load(wasmUrl, { priority: "low" }).then(compileModule)
    module.catch(() => (module = null))
  }
  return new WorkerClient(await module, host)
}

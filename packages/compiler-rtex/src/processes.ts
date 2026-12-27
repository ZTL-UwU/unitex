import { awake } from "./heartbeat.ts"
import {
  crashed,
  Engine,
  killed,
  type EngineOptions,
  type ProcessSpec,
} from "./engine.ts"

/** Where the full runs of a document happen: in the other worker. */
export interface Passes {
  start(id: number, spec: ProcessSpec): void
  go(id: number): void
  /** The core begins to wait for it. */
  limit(id: number): void
  /** What is left of the time for this compile in ms. */
  left(): number
  kill(id: number): void
}

/** A process in the other worker. */
interface Remote {
  state: "running" | "ended"
  code: number
  output: string
  /** Not for the preview. */
  isExport: boolean
  /** When the core began to wait for it. */
  since: number | null
  /** When its last page came, and the longest time without a new one in ms. */
  pageAt: number
  gap: number
}

/** The time that one request to a live engine can take. */
const liveLimit = 5000

/** An engine for single paragraphs that is not the core's yet. */
interface Prepared {
  /** What the core asked for, to tell whether it asks for the same again. */
  request: string
  spec: ProcessSpec
  /** Null until there is time for it. */
  engine: Engine | null
  /** How long it has read the preamble in ms. */
  time: number
}

const kept = 50
/** How long a run for an old text may go on without a new page, in ms. */
const patience = 10_000

/**
 * What the core asks of its host: to start programs and to talk to them. There is
 * only LuaTeX here. The pass worker already ran BibTeX and MakeIndex. The core says
 * when a document needs Biber.
 */
export class Processes {
  readonly #options: EngineOptions
  readonly #passes: Passes
  readonly #sleep: (ms: number) => void
  readonly #all = new Map<number, Engine | Remote>()
  #memory!: WebAssembly.Memory
  #nextId = 1
  /** The same after the runs so far, and what such a run can take as a whole. */
  #gap = patience
  #length: number
  readonly #timeoutMs: number
  /**
   * What a live engine can take in ms to read the preamble. If the core waits for
   * it, nobody can reach this worker meanwhile. The core tries again after the next
   * full run. At first nobody knows whether the preamble is only slow.
   */
  #patience: number
  /** How long the last preamble took that was read to its end. */
  #preambleTime = 0
  /** Whether the core knows where the paragraphs are. */
  #hasLayout = false
  #prepared: Prepared | null = null
  /** How long the engine that the core waits for had read the preamble before. */
  #readBefore = 0
  /** What the core copies next, by process. */
  readonly #ready = new Map<number, Uint8Array>()

  constructor(
    options: EngineOptions,
    passes: Passes,
    sleep: (ms: number) => void,
    /** The time for a whole compile in ms. */
    timeoutMs: number
  ) {
    this.#options = { ...options, pool: [] }
    this.#passes = passes
    this.#sleep = sleep
    this.#timeoutMs = timeoutMs
    this.#length = timeoutMs / 3
    this.#patience = (timeoutMs * 2) / 3
  }

  /** An engine has read the preamble in so many ms. */
  learn(ms: number) {
    this.#preambleTime = ms
    this.#patience = Math.max(this.#timeoutMs / 6, 3 * ms)
  }

  /** The core opens a document, and nothing from before belongs to it. */
  startAgain() {
    this.#prepared?.engine?.end(killed)
    this.#prepared = null
    this.#hasLayout = false
  }

  /** The first full run is over, so paragraphs can be typeset on their own. */
  takeLayout() {
    this.#hasLayout = true
  }

  /**
   * Lets the live engine for a new document read the preamble for about `ms`. False
   * if there is nothing to do.
   */
  prepare(ms: number): boolean {
    const prepared = this.#prepared
    if (!prepared || prepared.engine?.canRun === false) return false
    const engine = (prepared.engine ??= new Engine(
      this.#options,
      prepared.spec
    ))
    const start = awake()
    engine.go(ms, Math.max(1, this.#patience - prepared.time))
    prepared.time += awake() - start
    if (engine.state === "waits") this.learn(prepared.time)
    // The preamble may just be long. The core tries again after the next full run.
    if (engine.exceeded === "time") this.#patience *= 2
    return true
  }

  use(memory: WebAssembly.Memory) {
    this.#memory = memory
  }

  /** A run in the other worker is over. */
  finish(id: number, code: number, output: string) {
    const process = this.#all.get(id)
    if (!process || process instanceof Engine) return
    if (process.state === "ended") return
    Object.assign(process, { state: "ended", code, output })
    if (process.since === null || code === killed) return
    const now = awake()
    const gap = Math.max(process.gap, now - process.pageAt)
    this.#gap = Math.max(patience / 2, 3 * gap)
    this.#length = Math.max(this.#timeoutMs / 3, 3 * (now - process.since))
  }

  /**
   * A run in the other worker has new pages. After the last one it only waits for
   * BibTeX and MakeIndex, which have limits of their own.
   */
  turnPage(id: number, isLast: boolean) {
    const process = this.#all.get(id)
    if (!process || process instanceof Engine) return
    const now = awake()
    process.gap = Math.max(process.gap, now - process.pageAt)
    process.pageAt = isLast ? Infinity : now
  }

  /**
   * A run for the text before the last edit may still finish, so that there are
   * new pages while someone types. But if no more pages come for unusually long,
   * it may be the mistake that the edit repairs. So it may if they never end.
   * True if one was stopped.
   */
  stopOutdated(editedAt: number): boolean {
    const now = awake()
    let hasStopped = false
    for (const [id, process] of this.#all) {
      if (process instanceof Engine || process.isExport) continue
      const { state, since, pageAt } = process
      if (state === "ended" || since === null || since > editedAt) continue
      if (now - pageAt < this.#gap && now - since < this.#length) continue
      this.#kill(id)
      // The document may just be slow, and has to come to its end some time.
      this.#gap *= 2
      this.#length *= 2
      hasStopped = true
    }
    return hasStopped
  }

  /** The other worker is gone, and its runs with it. */
  loseRemote() {
    for (const process of this.#all.values()) {
      if (process instanceof Engine || process.state === "ended") continue
      Object.assign(process, { state: "ended", code: killed })
    }
  }

  /** Ends the runs of an export that nobody waits for any more. */
  stopExport() {
    for (const [id, process] of this.#all) {
      if (!(process instanceof Engine) && process.isExport) this.#kill(id)
    }
  }

  #kill(id: number) {
    const process = this.#all.get(id)
    if (!process || process.state === "ended") return
    if (process instanceof Engine) return process.end(killed)
    process.state = "ended"
    process.code = killed
    this.#passes.kill(id)
  }

  #bytes(at: number, length: number) {
    return new Uint8Array(this.#memory.buffer, at, length)
  }

  #start(name: string, spec: ProcessSpec): Engine | Remote | null {
    if (name !== "lualatex") return null
    if (spec.env.RTEX_RESP === undefined) {
      const isExport = spec.cwd.includes("/export-src")
      this.#passes.start(this.#nextId, spec)
      return {
        state: "running",
        code: -1,
        output: "",
        isExport,
        since: null,
        pageAt: 0,
        gap: 0,
      }
    }
    const request = JSON.stringify(spec)
    // The core would do nothing else until the engine has read the preamble, not
    // even start the full run, and has no use for it before the first layout. So it
    // hears that there is none, and asks again after that layout.
    if (!this.#hasLayout) {
      if (this.#prepared?.request !== request) {
        this.#prepared?.engine?.end(killed)
        const time = 0
        this.#prepared = { request, spec: engineSpec(spec), engine: null, time }
      }
      return null
    }
    const prepared = this.#prepared
    this.#prepared = null
    this.#readBefore = 0
    if (prepared?.engine) {
      if (
        prepared.request === request &&
        !hasBibliography(this.#options, spec)
      ) {
        this.#readBefore = prepared.time
        return prepared.engine
      }
      prepared.engine.end(killed)
    }
    // Without it, full runs show the edits, and the next compile has more time.
    if (this.#preambleTime * 1.25 > this.#passes.left()) return null
    return new Engine(this.#options, engineSpec(spec))
  }

  readonly imports = {
    host_spawn: (at: number, length: number): number => {
      const text = new TextDecoder().decode(this.#bytes(at, length))
      const spec = JSON.parse(text) as ProcessSpec
      spec.cwd ??= "/"
      const process = this.#start(spec.program.split("/").at(-1)!, spec)
      if (!process) return -1
      this.#all.set(this.#nextId, process)
      // The core is long done with older ones. What they printed can go.
      const old = this.#nextId - kept
      if (this.#all.get(old)?.state === "ended") this.#all.delete(old)
      return this.#nextId++
    },
    host_write: (id: number, at: number, length: number): number => {
      const process = this.#all.get(id)
      if (!process || process.state === "ended") return -1
      if (process instanceof Engine) {
        process.requests.push(this.#bytes(at, length).slice())
      } else {
        process.since = process.pageAt = awake()
        this.#passes.go(id)
      }
      return 0
    },
    /** -1 while it runs. */
    host_status: (id: number): number => {
      const process = this.#all.get(id)
      if (!process) return crashed
      if (process instanceof Engine && process.requests.length > 0) {
        process.go(Infinity, liveLimit)
      }
      return process.state === "ended" ? process.code : -1
    },
    host_kill: (id: number) => this.#kill(id),
    host_limit: (id: number, ms: number) => {
      const process = this.#all.get(id)
      if (process instanceof Engine) process.latest = awake() + ms
      else if (process?.state === "running") this.#passes.limit(id)
    },
    /** The length of the next answer, -1 at the end, -2 if it takes too long. */
    host_frame: (id: number, ms: number): number => {
      const process = this.#all.get(id)
      if (!(process instanceof Engine)) return -1
      const isStarting = process.state === "new" || process.state === "paused"
      const start = awake() - (isStarting ? this.#readBefore : 0)
      const limit = Math.min(this.#patience, this.#passes.left())
      const until = awake() + (isStarting ? Math.min(ms, limit) : ms)
      while (process.frames.length === 0) {
        if (process.state === "ended") {
          // The preamble may just be long.
          if (isStarting && process.exceeded === "time") this.#patience *= 2
          return process.code === killed ? -2 : -1
        }
        if (!process.canRun) return -2
        process.go(Infinity, Math.max(1, until - awake()))
      }
      if (isStarting) this.learn(awake() - start)
      const frame = process.frames.shift()!
      this.#ready.set(id, frame)
      return frame.length
    },
    /** How long the frame is, or what it printed. It has no other errors. */
    host_len: (id: number, what: number): number => {
      if (what !== 0) {
        const process = this.#all.get(id)
        const text = (what === 1 ? process?.output : null) ?? ""
        this.#ready.set(id, new TextEncoder().encode(text))
      }
      return this.#ready.get(id)?.length ?? 0
    },
    host_take: (id: number, _what: number, to: number) => {
      const data = this.#ready.get(id)
      if (data) this.#bytes(to, data.length).set(data)
      this.#ready.delete(id)
    },
    /** The core has nothing to do, so another engine can go on. */
    host_idle: (ms: number) => {
      for (const process of this.#all.values()) {
        if (!(process instanceof Engine) || !process.canRun) continue
        if (process.isLive && process.requests.length === 0) continue
        return process.go(Infinity, liveLimit)
      }
      this.#sleep(Math.min(ms, 5))
    },
  }
}

/**
 * Whether the core gives this engine a bibliography from the full run. biblatex
 * only reads it at the start of the document, so one that is past it is no good.
 */
function hasBibliography({ store }: EngineOptions, { args }: ProcessSpec) {
  return store.find(args.at(-1)!.replace(/\.tex$/, ".bbl")) !== null
}

/** Where tooling/texlive puts the files. Its engine.mjs has the same. */
const environment = {
  TZ: "UTC",
  TEXMFCNF: "/texmf-dist/web2c",
  TEXMFDIST: "/texmf-dist",
  TEXMFMAIN: "/texmf-dist",
  TEXMF: "!!/texmf-dist",
  TEXMFDBS: "!!/texmf-dist",
  TEXMFVAR: "/var/lib/texmf",
  TEXMFCACHE: "/var/lib/texmf",
}

/** LuaTeX decides by its name which format it loads. Commands never run. */
export const engineSpec = (spec: ProcessSpec): ProcessSpec => ({
  ...spec,
  args: [
    "-progname=lualatex",
    "-fmt=lualatex",
    "-no-shell-escape",
    ...spec.args,
  ],
  env: { ...environment, RTEX_HOST: "1", ...spec.env },
})

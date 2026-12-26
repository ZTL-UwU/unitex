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
}

/** The time that one request to a live engine can take. */
const liveLimit = 5000

const kept = 50
const allowance = 10_000

/**
 * What the core asks of its host: to start programs and to talk to them. There is
 * only LuaTeX. For every other program it hears that it does not exist, and says
 * so where the document needs one.
 */
export class Processes {
  readonly #options: EngineOptions
  readonly #passes: Passes
  readonly #sleep: (ms: number) => void
  readonly #all = new Map<number, Engine | Remote>()
  #memory!: WebAssembly.Memory
  #nextId = 1
  /** What a run for the preview can take in ms if the text has changed. */
  #allowance = allowance
  /**
   * What a live engine can take in ms to read the preamble. Nobody can reach this
   * worker meanwhile. The core tries again after the next full run.
   */
  #patience: number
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
    this.#patience = timeoutMs / 6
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
    const time = awake() - process.since
    this.#allowance = Math.max(allowance / 2, 3 * time)
  }

  /**
   * A run for the text before the last edit may still finish, so that there are
   * new pages while someone types. But if it takes unusually long, it may be the
   * mistake that the edit repairs. True if one was stopped.
   */
  stopOutdated(editedAt: number): boolean {
    const now = awake()
    let hasStopped = false
    for (const [id, process] of this.#all) {
      if (process instanceof Engine || process.isExport) continue
      const { state, since } = process
      if (state === "ended" || since === null || since > editedAt) continue
      if (now - since < this.#allowance) continue
      this.#kill(id)
      // The document may just be long, and has to come to its end some time.
      this.#allowance *= 2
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
      return { state: "running", code: -1, output: "", isExport, since: null }
    }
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
        process.since = awake()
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
      const isStarting = process.state === "new"
      const until = awake() + Math.min(ms, isStarting ? this.#patience : ms)
      while (process.frames.length === 0) {
        if (process.state === "ended") {
          // The preamble may just be long.
          if (isStarting && process.exceeded === "time") this.#patience *= 2
          return process.code === killed ? -2 : -1
        }
        if (!process.canRun) return -2
        process.go(Infinity, Math.max(1, until - awake()))
      }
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

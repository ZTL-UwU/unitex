import { engineMemory, outputLength } from "./limits.ts"
import type { CreateHost, HostModule } from "./host-module.ts"
import { TexliveError } from "./texlive.ts"
import { mountStore, type MountOptions } from "./store-fs.ts"

/** A process as the core describes it. */
export interface ProcessSpec {
  program: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

export interface EngineOptions extends MountOptions {
  create: CreateHost
  module: WebAssembly.Module
  /** Engines that ended, to use again. A new one would be there beside them. */
  pool?: HostModule[]
  /** Called while an engine is at work. */
  onTick?: () => void
}

/** `network`: it needed a file that could not be loaded. */
export type Exceeded = "time" | "memory" | "storage" | "network"

/** Exit codes besides those of the program. */
export const killed = -2
export const crashed = 134

class Killed extends Error {}
interface Start {
  parts: [number, Uint8Array][]
  stack: number
}
/** What belongs to an engine and not to the process that runs in it now. */
interface Shared {
  owner: Engine
  /** Its memory before the C library started, where it is not zero. */
  start: Start | null
  /** A frame that is not whole yet. */
  part: Uint8Array
}
const shared = new WeakMap<HostModule, Shared>()

/**
 * LuaTeX as a process: it starts, waits for requests, pauses, and ends. It runs
 * in this thread, but only for as long as `run` allows.
 */
export class Engine {
  state: "new" | "paused" | "waits" | "ended" = "new"
  /** What it printed. */
  output = ""
  code = -1
  /** Which limit ended it, or will as soon as it can. */
  exceeded: Exceeded | null = null
  /** Whether it typesets paragraphs while someone types. */
  readonly isLive: boolean
  readonly frames: Uint8Array[] = []
  readonly requests: Uint8Array[] = []
  /** When it is killed, by `performance.now()`. */
  latest = Infinity
  args: string[]
  #module: HostModule | null
  readonly #pool: HostModule[] | undefined
  #request: { data: Uint8Array; at: number } | null = null
  #deadline = Infinity
  #until = Infinity

  constructor(options: EngineOptions, spec: ProcessSpec) {
    this.args = spec.args
    this.isLive = spec.env.RTEX_RESP !== undefined
    this.#pool = options.pool
    const old = options.pool?.pop()
    if (old) {
      this.#module = old
      this.#renew(spec)
    } else {
      this.#module = this.#create(options, spec)
    }
    this.module.FS.chdir(spec.cwd)
  }

  get module(): HostModule {
    if (!this.#module) throw new Error("The engine is gone")
    return this.#module
  }

  #create(
    { create, module, pool, onTick, ...mount }: EngineOptions,
    { env }: ProcessSpec
  ): HostModule {
    const own: Shared = { owner: this, start: null, part: new Uint8Array(0) }
    const print = (line: string) => own.owner.print(`${line}\n`)
    const host = create({
      noInitialRun: true,
      noExitRuntime: true,
      thisProgram: "/usr/bin/luahbtex",
      print,
      printErr: print,
      stdin: () => null,
      instantiateWasm: (
        imports: WebAssembly.Imports,
        done: (instance: WebAssembly.Instance, from: WebAssembly.Module) => void
      ) => done(new WebAssembly.Instance(module, imports), module),
      preRun: [(host: HostModule) => Object.assign(host.ENV, env)],
      beforeStart:
        pool &&
        ((host: HostModule) => {
          own.start = startOf(host)
        }),
    })
    shared.set(host, own)
    host.tick = () => {
      onTick?.()
      return own.owner.#tick()
    }
    const { wasmMemory: memory } = host
    memory.grow = (pages) => {
      const isTooMuch = memory.buffer.byteLength + pages * 65_536 > engineMemory
      // Emscripten asks for some more at first, and then for what it needs.
      own.owner.exceeded = isTooMuch ? "memory" : null
      if (isTooMuch) throw new RangeError("Too much memory")
      return WebAssembly.Memory.prototype.grow.call(memory, pages)
    }

    const { FS } = host
    mountStore(FS, mount)
    const device = { open() {}, close() {}, llseek: () => 0 }
    const [requests, frames] = [FS.makedev(80, 0), FS.makedev(81, 0)]
    FS.registerDevice(requests, {
      ...device,
      read: (_: unknown, to: Uint8Array, at: number, length: number) => {
        const request = own.owner.#request
        if (!request) return 0
        const { data } = request
        const part = data.subarray(request.at, request.at + length)
        to.set(part, at)
        request.at += part.length
        return part.length
      },
    })
    FS.registerDevice(frames, {
      ...device,
      read: () => 0,
      write: (_: unknown, from: Uint8Array, at: number, length: number) => {
        let part = concat(own.part, from.subarray(at, at + length))
        while (part.length >= 4) {
          const view = new DataView(part.buffer, part.byteOffset)
          const end = 4 + view.getUint32(0, true)
          if (part.length < end) break
          own.owner.frames.push(part.slice(4, end))
          part = part.subarray(end)
        }
        own.part = part
        return length
      },
    })
    FS.mkdev("/dev/rtex-req", requests)
    FS.mkdev("/dev/rtex", frames)
    return host
  }

  /** Makes a used engine as it was when it was new. */
  #renew({ env }: ProcessSpec) {
    const { module } = this
    const { FS, HEAPU8: heap, ENV } = module
    const own = shared.get(module)!
    const { parts, stack } = own.start!
    for (const stream of [...FS.streams]) {
      if (stream && stream.fd > 2) FS.closeStream(stream.fd)
    }
    heap.fill(0, 0, module._sbrk(0))
    for (const [at, part] of parts) heap.set(part, at)
    module.stackRestore(stack)
    own.owner = this
    own.part = new Uint8Array(0)
    for (const name of Object.keys(ENV)) delete ENV[name]
    Object.assign(ENV, env)
    module.startAgain()
  }

  print(text: string) {
    const room = outputLength - this.output.length
    if (room > 0) this.output += text.slice(0, room)
  }

  #tick(): number {
    const now = performance.now()
    if (now > this.#deadline) this.exceeded = "time"
    if (this.exceeded) throw new Killed()
    return now > this.#until ? 1 : 0
  }

  /** Whether it has something to do. */
  get canRun() {
    if (this.state === "waits") return this.requests.length > 0
    return this.state !== "ended"
  }

  /** Takes a request if it waits for one, and runs. See `run`. */
  go(slice = Infinity, limit = Infinity) {
    if (this.state === "waits") {
      this.#request = { data: this.requests.shift()!, at: 0 }
    }
    this.run(slice, limit)
  }

  /** Runs until it waits or ends, pauses after `slice` ms, or dies at `limit`. */
  run(slice = Infinity, limit = Infinity): Engine["state"] {
    const { module } = this
    const now = performance.now()
    this.#until = now + slice
    this.#deadline = Math.min(now + limit, this.latest)
    try {
      const code =
        this.state === "new"
          ? module.callMain([...this.args])
          : module._host_go_on()
      const waits = module._host_waits()
      if (waits) this.state = waits === 1 ? "waits" : "paused"
      else this.end(code)
    } catch (error) {
      const { name, status } = error as { name?: string; status?: number }
      if (error instanceof Killed) this.end(killed)
      else if (name === "ExitStatus") this.end(status!)
      else {
        if (error instanceof TexliveError) this.exceeded = "network"
        this.print(`\n${String(error)}\n`)
        this.end(crashed)
      }
    }
    return this.state
  }

  end(code: number) {
    if (this.state === "ended") return
    this.state = "ended"
    this.code = code
    // One that crashed may be broken, and a large one would stay so large.
    const isGood = code !== crashed && this.exceeded !== "memory"
    if (isGood && this.#module) this.#pool?.push(this.#module)
    this.#module = null
  }
}

function startOf(host: HostModule): Start {
  const size = 65_536
  const parts: Start["parts"] = []
  const end = host._sbrk(0)
  for (let at = 0; at < end; at += size) {
    const part = host.HEAPU8.subarray(at, Math.min(end, at + size))
    if (part.some((byte) => byte !== 0)) parts.push([at, part.slice()])
  }
  return { parts, stack: host.stackSave() }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const all = new Uint8Array(a.length + b.length)
  all.set(a)
  all.set(b, a.length)
  return all
}

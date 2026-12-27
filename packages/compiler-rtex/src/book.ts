import type { Blocks } from "./blocks.ts"
import { type Snapshot } from "./blocks.ts"
import {
  closeFiles,
  crashed,
  Engine,
  type Exceeded,
  killed,
  type EngineOptions,
  type ProcessSpec,
} from "./engine.ts"
import { awake } from "./heartbeat.ts"
import type { HostModule } from "./host-module.ts"
import { Aliases } from "./store-fs.ts"
import type { Content, FileNode, Store } from "./store.ts"
import { isDeleted, Trace, type Use } from "./trace.ts"

/** The folder that a document can change. What is outside never does. */
export const work = "/w/"
/** Copies of an engine that are kept, and the time between two in ms. */
const maxCopies = 14
const interval = 1500

/** The full run of a document that the core asked for. */
export interface Run {
  readonly id: number
  /** The names that the engine sees, and the real ones they stand for now. */
  readonly names: Map<string, string>
  readonly program: string
  readonly args: string[]
  readonly cwd: string
  readonly env: Record<string, string>
  /** Runs with the same key can go on from each other's copies. */
  readonly key: string
  /**
   * `ready`: a copy of the start is there, so nothing happens before the core
   * asks for the layout. `waits`: the engine has read the preamble.
   */
  state: "new" | "ready" | "waits" | "paused" | "ended"
  /** Whether the core has asked for the layout, or only for getting ready. */
  isReleased: boolean
  latest: number
  output: string
  code: number
  exceeded: Exceeded | null
  /** How long it takes from the start of the document, without the pauses. */
  time: number
  /** How long the preamble took, if this run has read it and nobody was told. */
  preambleTime: number | null
  /** When a copy was not possible, by `time`. */
  tried: number
  /** Changed places. A copy just before one is worth more than others. */
  near: [path: string, at: number][]
}

interface Copy {
  memory: Snapshot
  stack: number
  streams: {
    fd: number
    path: string
    flags: number
    position: number
    use: number
  }[]
  output: string
  missing: Set<string>
  reads: Map<string, Use[]>
  written: Map<string, { content: Content; size: number }>
  time: number
}

/** Keeps its memory when it ends, because copies of it live on. */
class LastingEngine extends Engine {
  override end(code: number) {
    this.state = "ended"
    this.code = code
  }
}

/**
 * The full runs of a document in one engine, which goes on from a copy of itself
 * that had not read the changed text yet. What a copy has read is compared with
 * the files as they are now, so a run gives the same as one from the start.
 */
export class Book {
  readonly #options: Omit<EngineOptions, "aliases" | "pool">
  readonly #store: Store
  readonly #blocks: Blocks
  readonly #onWrite: (id: number, path: string) => void
  readonly #aliases = new Aliases()
  #engine: Engine | null = null
  /** The first one is where the document starts. */
  #copies: Copy[] = []
  /** The engine before it did anything. */
  #fresh: Copy | null = null
  #key: string | null = null
  #files = new Trace()
  #lastReads: Trace["reads"] | null = null
  #list = ""
  #isScanning = false
  #isWriting = false
  /** What runs, or was paused. */
  run: Run | null = null

  constructor(
    options: Omit<EngineOptions, "aliases" | "pool">,
    blocks: Blocks,
    /** A run has opened a file to write it. Gets its real path. */
    onWrite: (id: number, path: string) => void
  ) {
    this.#options = options
    this.#onWrite = onWrite
    this.#store = options.store
    this.#blocks = blocks
  }

  /**
   * Every run has a folder of its own, but an engine would remember its name. So
   * all of them have the same names inside of it.
   */
  request(id: number, spec: ProcessSpec): Run {
    const names = new Map<string, string>()
    const plain = (text: string) =>
      text.replace(/\b(pass|src-body)-\d+\b/g, (all, name: string) => {
        names.set(`${name}-N`, all)
        return `${name}-N`
      })
    const args = spec.args.map(plain)
    const cwd = plain(spec.cwd)
    const env = Object.fromEntries(
      Object.entries(spec.env).map(([name, value]) => [name, plain(value)])
    )
    return {
      id,
      names,
      program: spec.program,
      args,
      cwd,
      env,
      key: JSON.stringify([args, cwd, env]),
      state: "new",
      isReleased: false,
      latest: Infinity,
      output: "",
      code: -1,
      exceeded: null,
      time: 0,
      preambleTime: null,
      tried: 0,
      near: [],
    }
  }

  /** Works on a run for up to `slice` ms. */
  go(run: Run, slice: number) {
    if (run.state === "new") {
      this.#begin(run, slice)
      return
    }
    if (run.state === "waits") {
      // It has read the preamble, which may be another one by now.
      const start = this.#copies[0]
      if (!start || !this.#fits(start)) {
        this.#begin(run, slice)
        return
      }
      run.state = "paused"
      run.time = 0
    }
    this.#step(run, slice, false)
  }

  #begin(run: Run, slice: number) {
    this.run = run
    this.#aliases.replace(run.names)
    // A new file can be found where another one was before.
    const list = this.#namesIn(this.#real(run.cwd))
    if (this.#key === run.key && this.#list !== list) this.#dropCopies()
    this.#list = list
    const start = this.#key === run.key ? this.#copies[0] : undefined
    if (!start || !this.#fits(start)) {
      this.#dropCopies()
      this.#boot(run)
      run.time = 0
      this.#step(run, slice, true)
      return
    }
    if (!run.isReleased) {
      run.state = "ready"
      this.run = null
      return
    }
    let last = this.#copies.length - 1
    while (last > 0 && !this.#fits(this.#copies[last]!)) last--
    run.near = this.#changes()
    this.#dropCopies(last + 1)
    const copy = this.#copies[last]!
    this.#restore(copy, run)
    run.time = copy.time
    run.state = "paused"
  }

  #dropCopies(from = 0) {
    for (const { memory } of this.#copies.splice(from))
      this.#blocks.drop(memory)
  }

  /** Makes the engine new, or takes another one if the old cannot be used. */
  #boot(run: Run) {
    this.#isScanning = false
    if (this.#key === run.key && this.#engine && this.#fresh) {
      this.#restore(this.#fresh, run)
      return
    }
    this.close()
    this.#key = run.key
    const engine = new LastingEngine(
      {
        ...this.#options,
        aliases: this.#aliases,
        onMissing: (path) => {
          if (!this.#isWriting && path.startsWith(work)) {
            this.#files.addMissing(path)
          }
        },
      },
      run
    )
    this.#engine = engine
    this.#watch(engine.module)
    this.#blocks.use(engine.module.wasmMemory)
    this.#files = new Trace()
    this.#fresh = this.#copy(0, true)
  }

  /** Notes which files the engine reads and writes from now on. */
  #watch({ FS }: HostModule) {
    const { open } = FS
    FS.open = (path, flags, ...rest) => {
      if (path === "/dev/rtex-scan-on") this.#isScanning = true
      if (path === "/dev/rtex-scan-off") this.#isScanning = false
      const mode = typeof flags === "string" ? modes[flags]! : flags
      if (mode & 3) {
        this.#isWriting = true
        try {
          const stream = open(path, flags, ...rest)
          if (stream.path?.startsWith(work)) {
            this.#files.addWritten(stream.path, stream.node)
            if (this.run) this.#onWrite(this.run.id, this.#real(stream.path))
          }
          return stream
        } finally {
          this.#isWriting = false
        }
      }
      const stream = open(path, flags, ...rest)
      const file = stream.node?.stored
      const { written } = this.#files
      if (
        file &&
        !file.kids &&
        stream.path?.startsWith(work) &&
        !written.has(stream.path)
      ) {
        const use = { ...hold(file), isScan: this.#isScanning, position: 0 }
        this.#files.addRead(stream.path, use)
        stream.use = use
      }
      return stream
    }
  }

  /** Copies the engine, which must not be inside of a call. */
  #copy(time: number, must: boolean): Copy | null {
    const { module, output } = this.#engine!
    this.#files.forgetDeleted()
    const { reads, written, missing } = this.#files
    const memory = this.#blocks.save(module._sbrk(0), must)
    if (!memory) return null
    return {
      memory,
      time,
      stack: module.stackSave(),
      streams: module.FS.streams.flatMap((stream) => {
        if (!stream || stream.fd <= 2 || !stream.path) return []
        const { fd, path, flags, position } = stream
        const use = reads.get(path)?.indexOf(stream.use as Use) ?? -1
        return [{ fd, path, flags, position, use }]
      }),
      output,
      missing: new Set(missing),
      reads: new Map(
        [...reads].map(([path, uses]) => [
          path,
          uses.map((use) => ({ ...use })),
        ])
      ),
      written: new Map(
        [...written].map(([path, { stored }]) => [
          path,
          hold(stored as FileNode),
        ])
      ),
    }
  }

  #restore(copy: Copy, run: Run) {
    const engine = this.#engine!
    const { module } = engine
    const { FS } = module
    const end = module._sbrk(0)
    this.#aliases.replace(run.names)
    closeFiles(module)
    const { memory, stack, output } = copy
    if (memory.bytes > end) module._sbrk(memory.bytes - end)
    this.#blocks.load(memory, end)
    module.stackRestore(stack)
    engine.output = output
    engine.exceeded = null
    this.#isScanning = false

    // What it has read is the same as now, so the old contents can go.
    const reads: Trace["reads"] = new Map()
    for (const [path, uses] of copy.reads) {
      const file = copy.written.has(path) ? null : this.#file(path)
      const now = file && hold(file)
      reads.set(
        path,
        uses.map((use) => ({ ...use, ...now }))
      )
    }
    this.#files = Trace.of({ reads, missing: copy.missing })
    const { written } = this.#files
    for (const [path, old] of copy.written) {
      this.#store.put(this.#real(path), this.#part(old).slice())
      written.set(path, FS.lookupPath(path).node)
    }
    // The earlier copies need the same bytes. They share the new file, so the old
    // one can go.
    for (const other of this.#copies) {
      for (const [path, part] of other.written) {
        const file = written.get(path)?.stored as FileNode | undefined
        if (!file || part.content !== copy.written.get(path)?.content) continue
        if (part.size > file.size) continue
        part.content = file.content
        file.content.fixed = Math.max(file.content.fixed, part.size)
      }
    }
    for (const { fd, path, flags, position, use } of copy.streams) {
      const { node } = FS.lookupPath(path)
      const { id, mode, stream_ops, node_ops } = node
      const stream = FS.createStream(
        {
          node,
          path,
          id,
          flags,
          mode,
          seekable: true,
          position,
          stream_ops,
          node_ops,
          ungotten: [],
          error: false,
        },
        fd
      )
      if (use >= 0) stream.use = reads.get(path)![use]
    }
  }

  #part({ content, size }: { content: Content; size: number }): Uint8Array {
    if (size === 0) return new Uint8Array(0)
    return this.#store.bytesOf(content).subarray(0, size)
  }
  #real(path: string) {
    return this.#aliases.path(path)
  }
  #file(path: string): FileNode | null {
    const node = this.#store.find(this.#real(path))
    return node && !node.kids ? node : null
  }
  #namesIn(path: string): string {
    const node = this.#store.find(path)
    return node?.kids ? this.#store.names(node).sort().join("\n") : ""
  }

  /** Whether an engine that has read this would have read the same now. */
  #fits({ missing, reads }: Copy): boolean {
    for (const path of missing) {
      if (this.#store.find(this.#real(path))) return false
    }
    for (const [path, uses] of reads) {
      const file = this.#file(path)
      if (!file) return false
      for (const use of uses) {
        if (use.content === file.content && use.size === file.size) continue
        const [before, now] = [this.#part(use), this.#store.bytes(file)]
        const change = firstChange(before, now)
        if (change === null) {
          Object.assign(use, hold(file))
        } else if (use.isScan) {
          if (definitions(before) !== definitions(now)) return false
        } else if (use.position > change || use.position >= use.size) {
          return false
        }
      }
    }
    return true
  }

  /** Where the text differs from what the last whole run has read. */
  #changes(): Run["near"] {
    return [...(this.#lastReads ?? [])].flatMap(([path, uses]) => {
      const file = this.#file(path)
      if (!file || !path.includes("/src-body-N/")) return []
      const at = firstChange(this.#part(uses.at(-1)!), this.#store.bytes(file))
      return at === null ? [] : [[path, at] as [string, number]]
    })
  }

  #step(run: Run, slice: number, isFirst: boolean) {
    const engine = this.#engine!
    const start = awake()
    engine.state = isFirst ? "new" : "paused"
    engine.latest = run.latest
    engine.args = run.args
    const state = engine.run(slice)
    run.time += awake() - start

    if (state === "ended") {
      run.state = "ended"
      run.code = engine.code
      run.output = engine.output
      run.exceeded = engine.exceeded
      this.run = null
      this.#lastReads = this.#files.reads
      // Its memory cannot be trusted any more, or cannot get smaller.
      if (engine.code === crashed || engine.exceeded === "memory") this.close()
      return
    }
    if (state === "waits") {
      if (this.#copies.length === 0) {
        run.preambleTime = run.time
        this.#keep(run)
      }
      run.state = run.isReleased ? "paused" : "waits"
      return
    }
    run.state = "paused"
    const last = this.#copies.at(-1)
    if (!last) return
    const isNear = run.near.some(([path, at]) =>
      engine.module.FS.streams.some((stream) => {
        if (stream?.path !== path || !stream.use) return false
        const { position } = stream.use as Use
        return position <= at && position > at - 8192
      })
    )
    if (isNear) run.near = []
    if (isNear || run.time - Math.max(last.time, run.tried) > interval) {
      this.#keep(run)
    }
  }

  #keep(run: Run) {
    // A file without a name could not be opened again.
    const { streams } = this.#engine!.module.FS
    const isLost = streams.some((stream) => {
      const file = stream?.node?.stored
      return file && isDeleted(file)
    })
    if (isLost || this.#files.isFull) return
    const must = this.#copies.length === 0
    let copy = this.#copy(run.time, must)
    while (!copy) {
      if (this.#copies.length < 3) {
        run.tried = run.time
        return
      }
      this.#thin()
      copy = this.#copy(run.time, must)
    }
    this.#copies.push(copy)
    if (this.#copies.length > maxCopies) this.#thin()
  }

  /** One copy less: the one that has the closest neighbours. */
  #thin() {
    const copies = this.#copies
    let [best, smallest] = [1, Infinity]
    for (let i = 1; i < copies.length - 1; i++) {
      const gap = copies[i + 1]!.time - copies[i - 1]!.time
      if (gap < smallest) [best, smallest] = [i, gap]
    }
    this.#blocks.drop(copies.splice(best, 1)[0]!.memory)
  }

  /** Every content that a copy, this run or the last one may still read. */
  *contents(): Generator<Content> {
    const copies = this.#fresh ? [this.#fresh, ...this.#copies] : []
    for (const { reads, written } of copies) {
      for (const uses of reads.values())
        for (const use of uses) yield use.content
      for (const { content } of written.values()) yield content
    }
    for (const reads of [this.#files.reads, this.#lastReads ?? new Map()]) {
      for (const uses of (reads as Trace["reads"]).values()) {
        for (const { content } of uses) yield content
      }
    }
    const { streams } = this.#engine?.module.FS ?? { streams: [] }
    const open = streams.flatMap((stream) => (stream ? [stream.node] : []))
    for (const node of [...this.#files.written.values(), ...open]) {
      const file = node?.stored
      if (file && !file.kids) yield file.content
    }
  }

  drop(run: Run) {
    if (this.run === run) this.run = null
    run.state = "ended"
    run.code = killed
  }

  /** Forgets the engine and all copies. */
  close() {
    this.#dropCopies()
    if (this.#fresh) this.#blocks.drop(this.#fresh.memory)
    this.#fresh = null
    this.#engine = null
    this.#key = null
    this.#lastReads = null
    this.#files = new Trace()
  }
}

/** The bytes of a file as they are now. Whoever writes there gets a copy. */
function hold(file: FileNode) {
  const { content, size } = file
  content.fixed = Math.max(content.fixed, size)
  return { content, size }
}

/** Where two texts begin to differ. Null if they are equal. */
function firstChange(a: Uint8Array, b: Uint8Array): number | null {
  const length = Math.min(a.length, b.length)
  let i = 0
  while (i < length && a[i] === b[i]) i++
  return i === a.length && i === b.length ? null : i
}

/** What rtex's search for definitions sees of a file. */
function definitions(data: Uint8Array): string {
  const text = new TextDecoder("latin1").decode(data)
  const found = text.match(
    /\\(\w*(command|Command|def|let|glossaryentry|acronym|abbreviation|glsentries)|setlength|input|include|subfile)\b[^\n]{0,120}/g
  )
  return (found ?? []).join("\n")
}

/** What Emscripten's names for ways to open a file mean. */
const modes: Record<string, number> = {
  r: 0,
  "r+": 2,
  w: 577,
  "w+": 578,
  a: 1025,
  "a+": 1026,
}

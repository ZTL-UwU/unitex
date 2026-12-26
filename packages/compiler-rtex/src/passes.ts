import type { Blocks } from "./blocks.ts"
import { Book, type Run } from "./book.ts"
import {
  Engine,
  killed,
  type EngineOptions,
  type ProcessSpec,
} from "./engine.ts"
import { awake, type Heart } from "./heartbeat.ts"
import { preparationTime, resultBytes } from "./limits.ts"
import type { PassRequest, PassResponse } from "./messages.ts"
import { readPdfLinks } from "./pdf-links.ts"
import { engineSpec } from "./processes.ts"
import {
  applyChanges,
  buffersOf,
  changesFor,
  type Changes,
  type Known,
} from "./sync.ts"

/** With the place in our code, which is all that a report can tell. */
export const detailOf = (error: unknown) =>
  error instanceof Error ? (error.stack ?? String(error)) : String(error)

/** How long an engine runs before the worker reads its messages again. */
const slice = 20

/**
 * The one to work on next. One that the core waits for goes before one that only
 * gets ready, which may not take for ever: its document could have an endless loop.
 */
export function nextJob<
  T extends {
    id: number
    isReleased: boolean
    work: { state: string; time?: number }
  },
>(jobs: Iterable<T>): T | undefined {
  return [...jobs]
    .filter(({ work, isReleased }) =>
      isReleased
        ? ["new", "paused", "waits"].includes(work.state)
        : work.state === "new" ||
          (work.state === "paused" && work.time! < preparationTime)
    )
    .sort(
      (a, b) => Number(b.isReleased) - Number(a.isReleased) || a.id - b.id
    )[0]
}

interface Job {
  id: number
  /** Where it writes. */
  folder: string
  /** Its PDF and log have this name. A document can write others. */
  name: string
  /** A run for the preview, or one of its own for an export. */
  work: Run | Engine
  isReleased: boolean
  /** How many pages it has, and when the session heard of new ones. */
  pages: number
  toldAt: number
}

/** The full runs of a session, one at a time. */
export class PassRunner {
  readonly #options: EngineOptions
  readonly #book: Book
  readonly #jobs = new Map<number, Job>()
  readonly #known: Known = new Map()
  readonly #send: (response: PassResponse, moved: ArrayBuffer[]) => void
  readonly #turn: () => Promise<void>
  readonly #heart: Heart
  /** Messages that came while an engine ran. See `Session`. */
  readonly #inbox: PassRequest[] = []
  #isRunning = false
  #opening: number | null = null
  #isInside = false
  #suspendedAt: number | null = null

  constructor(
    options: EngineOptions,
    blocks: Blocks,
    send: (response: PassResponse, moved: ArrayBuffer[]) => void,
    /** Lets the worker read its messages. */
    turn: () => Promise<void>,
    heart: Heart
  ) {
    this.#options = options
    this.#book = new Book(options, blocks)
    this.#send = send
    this.#turn = turn
    this.#heart = heart
  }

  receive(message: PassRequest) {
    this.#inbox.push(message)
    if (!this.#isInside) this.#wake()
  }

  #wake() {
    if (this.#isRunning) return
    this.#isRunning = true
    this.#loop().catch((error: unknown) =>
      this.#send({ type: "crash", detail: detailOf(error) }, [])
    )
  }

  async #loop() {
    for (;;) {
      this.#heart.beat("works")
      for (const message of this.#inbox.splice(0)) this.#take(message)
      const job =
        this.#suspendedAt === null ? nextJob(this.#jobs.values()) : undefined
      if (!job && this.#inbox.length === 0) {
        this.#isRunning = false
        this.#heart.beat("idle")
        return
      }
      if (job) {
        this.#isInside = true
        try {
          this.#work(job)
        } finally {
          this.#isInside = false
        }
      }
      this.#options.store.sweep()
      await this.#turn()
    }
  }

  #take(message: PassRequest) {
    const { store } = this.#options
    switch (message.type) {
      case "start": {
        const { id, spec, changes } = message
        applyChanges(this.#known, store, changes)
        this.#start(id, spec)
        return
      }
      case "go": {
        applyChanges(this.#known, store, message.changes)
        const job = this.#jobs.get(message.id)
        if (!job) return
        job.isReleased = true
        if (job.work instanceof Engine) return
        if (message.opening) this.#opening = message.id
        job.work.isReleased = true
        if (job.work.state === "ready") job.work.state = "new"
        return
      }
      case "limit": {
        const job = this.#jobs.get(message.id)
        if (job) job.work.latest = awake() + message.ms
        return
      }
      case "kill": {
        const job = this.#jobs.get(message.id)
        if (!job) return
        if (job.work instanceof Engine) job.work.end(killed)
        else this.#book.drop(job.work)
        this.#jobs.delete(message.id)
        return
      }
      case "suspend":
        this.#suspend(message.isSuspended)
    }
  }

  #start(id: number, spec: ProcessSpec) {
    const { store } = this.#options
    const flag = (name: string) =>
      spec.args.find((arg) => arg.startsWith(name))?.slice(name.length)
    const folder = flag("--output-directory=") ?? spec.cwd
    const name = flag("--jobname=") ?? "texput"
    store.makeFolder(folder)
    store.makeFolder(spec.cwd)
    // Those for the preview start before the core needs them, and then wait.
    const waits = spec.args.at(-1)?.includes("rtex-bg") ?? false
    const ready = engineSpec(spec)
    const work = waits
      ? this.#book.request(id, ready)
      : new Engine({ ...this.#options }, ready)
    const isReleased = !waits
    const pages = { pages: 0, toldAt: -Infinity }
    this.#jobs.set(id, { id, folder, name, work, isReleased, ...pages })
  }

  #suspend(isSuspended: boolean) {
    const now = awake()
    if (isSuspended) {
      this.#suspendedAt ??= now
      return
    }
    // The time in which nothing ran does not count.
    const pause = now - (this.#suspendedAt ?? now)
    this.#suspendedAt = null
    for (const { work } of this.#jobs.values()) work.latest += pause
  }

  #work(job: Job) {
    if (job.work instanceof Engine) {
      job.work.go(slice)
      if (job.work.state === "ended") this.#end(job, job.work)
      return
    }
    const book = this.#book
    const other = book.run
    if (other && other !== job.work && this.#jobs.has(other.id)) {
      if (other.isReleased) job = this.#jobs.get(other.id)!
      else {
        // It only got ready, and starts again later.
        other.state = "new"
        book.run = null
      }
    }
    const run = job.work as Run
    book.go(run, slice)
    if (run.preambleTime !== null) {
      this.#send({ type: "preamble", ms: run.preambleTime }, [])
      run.preambleTime = null
    }
    if (run.state === "ended") this.#end(job, run)
    else if (job.isReleased) this.#turnPages(job)
  }

  #hasPage({ folder, name }: Job, page: number) {
    const path = `${folder}/${name}.rtex-page${page}.bin`
    return this.#options.store.find(path) !== null
  }

  #turnPages(job: Job) {
    if (this.#opening === job.id) this.#firstPages(job)
    const now = awake()
    if (now - job.toldAt < 1000 || !this.#hasPage(job, job.pages + 1)) return
    while (this.#hasPage(job, job.pages + 1)) job.pages++
    job.toldAt = now
    this.#send({ type: "pages", id: job.id }, [])
  }

  /**
   * Capture closes each page before starting the next. Only borrow the first
   * three, once. The ordinary layout still takes all pages from the core.
   */
  #firstPages({ id, folder, name }: Job) {
    const { store } = this.#options
    const path = (n: number) => `${folder}/${name}.rtex-page${n}.bin`
    if (!store.find(path(4))) return
    this.#opening = null
    const lists: Uint8Array<ArrayBuffer>[] = []
    let left = 2 ** 20
    for (let n = 1; n <= 3; n++) {
      const file = store.find(path(n))
      if (!file || file.kids || file.size > left) break
      left -= file.size
      lists.push(store.copy(file) as Uint8Array<ArrayBuffer>)
    }
    this.#send(
      { type: "opening", id, lists },
      lists.map((list) => list.buffer)
    )
  }

  #end({ id, folder, name }: Job, work: Run | Engine) {
    const { store } = this.#options
    this.#jobs.delete(id)
    const all = changesFor(this.#known, store, resultBytes)
    // Not what a run that gets ready has written meanwhile, but its caches.
    const isShown = (path: string) =>
      path.startsWith(`${folder}/`) || path.startsWith("/var/")
    const changes: Changes = {
      files: all.files.filter(({ path }) => isShown(path)),
      gone: all.gone.filter(isShown),
    }
    for (const { path } of all.files)
      if (!isShown(path)) this.#known.delete(path)

    const fileOf = (ending: string) =>
      changes.files.find(({ path }) => path === `${folder}/${name}${ending}`)
    const pdf = fileOf(".pdf")
    const { output } = work
    const exceeded = work.exceeded ?? (all.cut.length > 0 ? "storage" : null)
    const code = exceeded ? killed : work.code
    this.#send(
      {
        type: "end",
        id,
        code,
        output,
        exceeded,
        log: fileOf(".log")?.path ?? null,
        links: pdf?.data ? readPdfLinks(pdf.data) : null,
        changes,
      },
      buffersOf(changes)
    )
    for (const path of all.cut) store.removePath(path)
    // The snapshots have those files too.
    if (all.cut.length > 0) this.#book.close()
    for (const { path } of changes.files) {
      // Large, and only the core reads it.
      if (!path.endsWith(".rtex.json")) continue
      store.removePath(path)
      this.#known.delete(path)
    }
    const isBusy = [...this.#jobs.values()].some(
      ({ work }) => work instanceof Engine
    )
    if (!isBusy) store.collect(this.#book.contents())
  }
}

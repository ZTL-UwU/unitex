import type { FullRun, References } from "./references.ts"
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

interface Job extends FullRun {
  id: number
  /** A run for the preview, or one of its own for an export. */
  work: Run | Engine
  isReleased: boolean
  /** How many pages it has, and when the session heard of new ones. */
  pages: number
  toldAt: number
}

/** The full runs of a session, one at a time. */
export class PassRunner {
  readonly #references: References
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
    heart: Heart,
    references: References
  ) {
    this.#options = options
    this.#book = new Book(options, blocks, (id, path) =>
      this.#firstPages(id, path)
    )
    this.#send = send
    this.#turn = turn
    this.#heart = heart
    this.#references = references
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
          await this.#work(job)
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
        this.#makeFolders(job)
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

  /**
   * LaTeX writes the .aux file of `parts/one.tex` into the same folder beside its
   * PDF, and cannot make that. The core did, but only files come from there. It
   * finds that file from the folder of the main file too.
   */
  #makeFolders({ folder, root, main }: Pick<Job, "folder" | "root" | "main">) {
    const { store } = this.#options
    const folders = new Set<string>()
    for (const [path] of store.files(root))
      folders.add(path.slice(root.length, path.lastIndexOf("/")))
    const home = ("/" + main).slice(0, main.lastIndexOf("/") + 1)
    if (home)
      for (const path of [...folders])
        if (path.startsWith(home + "/")) folders.add(path.slice(home.length))
    for (const path of folders) {
      try {
        store.makeFolder(folder + path)
      } catch {
        // The document has written a file with that name.
      }
    }
  }

  #start(id: number, spec: ProcessSpec) {
    const { store } = this.#options
    const flag = (name: string) =>
      spec.args.find((arg) => arg.startsWith(name))?.slice(name.length)
    const folder = flag("--output-directory=") ?? spec.cwd
    const name = flag("--jobname=") ?? "texput"
    // The core ends each command with it.
    const main = /\\input\{([^{}]*)\}$/.exec(spec.args.at(-1) ?? "")?.[1] ?? ""
    store.makeFolder(folder)
    store.makeFolder(spec.cwd)
    this.#makeFolders({ folder, root: spec.cwd, main })
    // Those for the preview start before the core needs them, and then wait.
    const waits = spec.args.at(-1)?.includes("rtex-bg") ?? false
    const ready = engineSpec(spec)
    const work = waits
      ? this.#book.request(id, ready)
      : new Engine({ ...this.#options }, ready)
    this.#jobs.set(id, {
      id,
      folder,
      root: spec.cwd,
      main,
      name,
      work,
      isReleased: !waits,
      pages: 0,
      toldAt: -Infinity,
    })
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

  async #work(job: Job) {
    if (job.work instanceof Engine) {
      job.work.go(slice)
      if (job.work.state === "ended") await this.#end(job, job.work)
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
    if (run.state === "ended") await this.#end(job, run)
    else if (job.isReleased) this.#turnPages(job)
  }

  #hasPage({ folder, name }: Job, page: number) {
    const path = `${folder}/${name}.rtex-page${page}.bin`
    return this.#options.store.find(path) !== null
  }

  #turnPages(job: Job) {
    const now = awake()
    if (now - job.toldAt < 1000 || !this.#hasPage(job, job.pages + 1)) return
    while (this.#hasPage(job, job.pages + 1)) job.pages++
    job.toldAt = now
    this.#send({ type: "pages", id: job.id, isLast: false }, [])
  }

  /**
   * Capture closes each page before it starts the next, and the last one before it
   * writes the `.rtex.json` about all of them. Only borrow the first three, once:
   * when the fourth begins, or when there are no more. The engine still has to
   * write the PDF then, and does not pause meanwhile, so this happens inside of
   * its call. The ordinary layout still takes all pages from the core, so the run
   * goes on whatever happens here.
   */
  #firstPages(id: number, written: string) {
    const job = this.#jobs.get(id)
    if (!job || this.#opening !== id) return
    const { store } = this.#options
    const { folder, name } = job
    const path = (n: number) => `${folder}/${name}.rtex-page${n}.bin`
    const isAll = written === `${folder}/${name}.rtex.json`
    if (!isAll && written !== path(4)) return
    this.#opening = null
    const lists: Uint8Array<ArrayBuffer>[] = []
    let left = 2 ** 20
    try {
      for (let n = 1; n <= 3; n++) {
        const file = store.find(path(n))
        if (!file || file.kids || file.size > left) break
        left -= file.size
        lists.push(store.copy(file) as Uint8Array<ArrayBuffer>)
      }
    } catch {
      // Such as a page that the browser cannot read back from the disk.
    }
    if (lists.length === 0) return
    this.#send(
      { type: "opening", id, lists, isAll },
      lists.map((list) => list.buffer)
    )
  }

  async #end(job: Job, work: Run | Engine) {
    const { store } = this.#options
    const { id, folder, name } = job
    this.#jobs.delete(id)
    const stopped = () =>
      this.#inbox.some(
        (message) => message.type === "kill" && message.id === id
      )
    this.#heart.beat("loads")
    // LuaTeX ends with 1 after any mistake, also if it has all the pages.
    const isWhole =
      (work.code === 0 || work.code === 1) &&
      !work.exceeded &&
      !work.output.includes("Fatal error occurred, no output PDF")
    this.#send({ type: "pages", id, isLast: true }, [])
    const reports = isWhole
      ? await this.#references.update(store, job, stopped)
      : []
    this.#heart.beat("works")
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
        reports,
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

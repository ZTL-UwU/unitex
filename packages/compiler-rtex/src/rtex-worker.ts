/**
 * The workers of a session share this script. One has the core and the engine that
 * typesets single paragraphs, and talks to the page. The other one has the engine
 * for the full runs. Short-lived workers run BibTeX and MakeIndex, and load files
 * of TeX Live ahead of time.
 * The file name selects the policy in policy.ts.
 */
import { CompilerError, type CompilerErrorData } from "@unitex/compiler-api"
import create from "@unitex/rtex-engine/host.mjs"

import { loadObjects, type LoadRequest } from "./ahead-load.ts"
import { References } from "./references.ts"
import { runProgram, started, type Program, type Result } from "./program.ts"
import * as text from "./text.ts"
import { Blocks } from "./blocks.ts"
import { Core } from "./core.ts"
import { Heart, patienceFor, Watch } from "./heartbeat.ts"
import type { CreateHost } from "./host-module.ts"
import { snapshotBytes, snapshotMemory, writtenBytes } from "./limits.ts"
import type {
  Calls,
  CallName,
  PassRequest,
  PassResponse,
  Request,
  Response,
  Setup,
} from "./messages.ts"
import { detailOf, PassRunner } from "./passes.ts"
import { engineHash } from "./pinned.ts"
import { Processes } from "./processes.ts"
import { Scratch } from "./scratch.ts"
import { RtexSession } from "./session.ts"
import { scratchFile, shareOfSpace } from "./scratch-file.ts"
import { Store } from "./store.ts"
import type { Changes, Known } from "./sync.ts"
import { buffersOf, changesFor } from "./sync.ts"
import { fetchFrom, Texlive, TexliveError } from "./texlive.ts"
import { texliveLayer } from "./texlive-layer.ts"

const support = import.meta.glob<string>(
  "../node_modules/@unitex/rtex-engine/tex/**/*",
  { query: "?raw", import: "default", eager: true }
)
/** What an engine sees of the files. */
const tops = [
  "/usr",
  "/etc",
  "/var",
  "/home/user",
  "/w",
  "/rtex",
  "/tmp",
  "/texmf-dist",
]

const reply = (response: Response, moved: Transferable[] = []) =>
  postMessage(response, { transfer: moved })

/** Lets the worker read its messages, sooner than a timer would. */
const turn = (() => {
  const { port1, port2 } = new MessageChannel()
  const waiting: (() => void)[] = []
  port1.onmessage = () => waiting.shift()?.()
  return () =>
    new Promise<void>((resolve) => {
      waiting.push(resolve)
      port2.postMessage(null)
    })
})()

const load = (url: string) => WebAssembly.compileStreaming(fetch(url))

/** A file of this worker in the session's folder. */
const pathOf = ({ folder, prefix }: Setup, name: string) =>
  folder === null ? null : `${folder}/${prefix}-${name}`

async function openStore(setup: Setup, heart: Heart) {
  const { url, version } = setup.texlive
  const [index, start] = ["index", "start"].map(
    (stage) =>
      new Promise<void>((resolve) =>
        setup.ahead.addEventListener("message", ({ data }) => {
          if (data === stage) resolve()
        })
      )
  )
  setup.ahead.start()
  // Silence while it waits would count as a hang.
  heart.beat("loads")
  await index
  const fetchObject = fetchFrom(url)
  const texlive = new Texlive(version, engineHash, (hash, isAgain) => {
    heart.beat("loads")
    try {
      return fetchObject(hash, isAgain)
    } finally {
      heart.beat("works")
    }
  })
  const path = pathOf(setup, "files")
  // There are two of them, and the copies of an engine.
  const room = path === null ? 0 : await shareOfSpace(1 / 8)
  const { spill } = new Scratch(await scratchFile(path, room), writtenBytes)
  const store = new Store(spill, texliveLayer(texlive, spill))
  store.put("/usr/bin/luahbtex", new Uint8Array(1))
  store.put("/usr/bin/lualatex", new Uint8Array(1))
  for (const [path, text] of Object.entries(support)) {
    const name = path.split("/rtex-engine/tex/").at(-1)!
    store.put(`/rtex/tex/${name}`, new TextEncoder().encode(text))
  }
  for (const path of ["/w/project", "/w/build", "/tmp", "/home/user", "/etc"]) {
    store.makeFolder(path)
  }
  heart.beat("loads")
  await start
  heart.beat("works")
  // The page's end closes with it.
  setup.ahead.close()
  return { store, texlive }
}

const hostOptions = (
  store: Store,
  module: WebAssembly.Module,
  heart: Heart
) => ({
  create: create as CreateHost,
  module,
  store,
  tops,
  onTick: () => heart.beat("works"),
})

/** Until there is something to do again. The core never waits for long. */
function sleep(ms: number) {
  const until = performance.now() + Math.min(ms, 5)
  while (performance.now() < until);
}

async function openSession(setup: Setup, input: Calls["open"]["input"]) {
  const { urls } = setup
  let { port } = setup
  const [host, core, hash] = await Promise.all([
    load(urls.host),
    load(urls.core),
    load(urls.hash),
  ])
  const send = (message: PassRequest, changes?: Changes) =>
    port.postMessage(message, changes ? buffersOf(changes) : [])
  send({ type: "open", host, hash })

  const heart = new Heart((beat) => reply({ type: "beat", beat }))
  const { store, texlive } = await openStore(setup, heart)
  const known: Known = new Map()
  let session: RtexSession | null = null
  const processes = new Processes(
    hostOptions(store, host, heart),
    {
      start(id, spec) {
        const changes = changesFor(known, store)
        send({ type: "start", id, spec, changes }, changes)
      },
      go(id) {
        const changes = changesFor(known, store)
        const opening = session!.passStarted(id)
        send({ type: "go", id, changes, opening }, changes)
      },
      limit: (id) => send({ type: "limit", id, ms: session!.limit() }),
      left: () => session!.limit(),
      kill: (id) => send({ type: "kill", id }),
    },
    sleep,
    input.timeoutMs
  )
  const print = (text: string) => {
    if (import.meta.env.DEV) console.debug(text)
  }
  session = new RtexSession(
    {
      store,
      known,
      core: new Core(core, processes, { store, print, sleep }),
      processes,
      search: (name) => texlive.search(name, "/texmf-dist/fonts/"),
      toPasses: send,
      watch: new Watch(patienceFor(input.timeoutMs)),
      onStuck: () => reply({ type: "stuck" }),
      heart,
      turn,
    },
    input
  )
  const { failure } = session
  failure.catch((error: unknown) =>
    reply({ type: "error", id: null, error: describe(error) })
  )
  const listen = () => {
    port.onmessage = ({ data }: MessageEvent<PassResponse>) =>
      session.receive(data)
  }
  listen()
  const replacePasses = (next: MessagePort) => {
    port.close()
    session.replacePasses(() => {
      port = next
      send({ type: "open", host, hash })
      listen()
    })
  }
  return { session, replacePasses }
}

async function answer(
  session: RtexSession,
  request: Exclude<Extract<Request, { id: number }>, { type: "open" }>
): Promise<Calls[CallName]["output"]> {
  switch (request.type) {
    case "compile":
      await session.compile(request.input, (event) =>
        reply({ type: "event", event })
      )
      return null
    case "export":
      return session.export()
    case "sourceToPage":
      return session.sourceToPage(request.input)
    case "pageToSource":
      return session.pageToSource(request.input)
    case "commands":
      return session.commands()
  }
}

function describe(error: unknown): CompilerErrorData {
  if (error instanceof CompilerError) return error.data
  const detail = detailOf(error)
  if (error instanceof TexliveError) {
    const missing = [{ kind: "toolchain" as const, name: "TeX Live" }]
    return { reason: "missing", detail: error.message, missing }
  }
  const isMemory = /out of memory|allocation/i.test(detail)
  return { reason: isMemory ? "memory" : "crash", detail }
}

function runSession(setup: Setup) {
  let opened: ReturnType<typeof openSession> | null = null
  onmessage = ({ data }: MessageEvent<Request>) => {
    if (data.type === "open") {
      opened = openSession(setup, data.input)
      opened.then(
        () => reply({ type: "reply", id: data.id, output: null }),
        (error: unknown) =>
          reply({ type: "error", id: data.id, error: describe(error) })
      )
      return
    }
    // Never before the answer to `open`, and always in order.
    void opened!.then(({ session, replacePasses }) => {
      if (data.type === "passes") return replacePasses(data.port)
      if (data.type === "update") return session.update(data.changes)
      if (data.type === "cancel") return session.cancel()
      const { id } = data
      answer(session, data).then(
        (output) => reply({ type: "reply", id, output }),
        (error: unknown) => reply({ type: "error", id, error: describe(error) })
      )
    })
  }
}

function runPasses(setup: Setup) {
  const { port } = setup
  const send = (message: PassResponse, moved: ArrayBuffer[] = []) =>
    port.postMessage(message, moved)
  let runner: Promise<PassRunner> | null = null
  port.onmessage = ({ data }: MessageEvent<PassRequest>) => {
    if (data.type === "open") {
      runner = openRunner(setup, data, send)
      runner.catch((error: unknown) =>
        send({ type: "crash", detail: detailOf(error) })
      )
      return
    }
    void runner!.then((runner) => runner.receive(data))
  }
}

async function openRunner(
  setup: Setup,
  { host, hash }: Extract<PassRequest, { type: "open" }>,
  send: (message: PassResponse, moved: ArrayBuffer[]) => void
) {
  const heart = new Heart((beat) => send({ type: "beat", beat }, []))
  const { store, texlive } = await openStore(setup, heart)
  const path = pathOf(setup, "blocks")
  const limit =
    path === null
      ? snapshotMemory
      : Math.min(snapshotBytes, await shareOfSpace(1 / 2))
  const file = await scratchFile(path, limit)
  const blocks = new Blocks(
    file,
    hash,
    file.isMemory ? Math.min(limit, snapshotMemory) : limit
  )
  heart.beat("idle")
  return new PassRunner(
    hostOptions(store, host, heart),
    blocks,
    send,
    turn,
    heart,
    new References(texlive, startProgram)
  )
}

// The page owns the disposable worker, so it can stop even a program that
// never returns. The files travel directly through the channel.
function startProgram(job: Program) {
  return new Promise<Result>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const input = new MessageChannel()
    port1.onmessage = ({ data }: MessageEvent<Result>) => {
      port1.close()
      // Not before: Firefox loses the job if its other end is still on the way.
      input.port1.close()
      resolve(data)
    }
    postMessage(job.name, { transfer: [input.port2, port2] })
    // A store view may refer to a much larger buffer with unrelated files.
    const files = new Map(
      Array.from(job.files, ([path, data]) => [path, data.slice()])
    )
    input.port1.postMessage(
      { ...job, files },
      [...files.values()].map((data) => data.buffer)
    )
  })
}

onmessage = ({
  data,
  ports,
}: MessageEvent<Setup | LoadRequest | { role: "program"; url: string }>) => {
  if (data.role === "program") {
    ports[0]!.onmessage = ({ data: job }: MessageEvent<Program>) =>
      void load(data.url)
        .then((module) => {
          postMessage(started)
          return runProgram(module, job)
        })
        .then(
          (result) => postMessage(result),
          () => postMessage({ error: text.unreachable })
        )
  } else if (data.role === "ahead") {
    void loadObjects(data, (hash) => postMessage(hash)).then(() =>
      postMessage(null)
    )
  } else if (data.role === "session") runSession(data)
  else runPasses(data)
}

/**
 * The script of both workers of a session. One has the core and the engine that
 * typesets single paragraphs, and talks to the page. The other one has the engine
 * for the full runs. Its file name is how a server knows which script gets the
 * policy in policy.ts.
 */
import { CompilerError, type CompilerErrorData } from "@unitex/compiler-api"
import create from "@unitex/rtex-engine/host.mjs"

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
import {
  memoryFile,
  Scratch,
  withOverflow,
  type ScratchFile,
} from "./scratch.ts"
import { RtexSession } from "./session.ts"
import { openFile } from "./storage.ts"
import { StorageFull, Store } from "./store.ts"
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

/** A file in the session's folder, or in memory if there is none. */
async function scratchFile(
  { folder, prefix }: Setup,
  name: string
): Promise<ScratchFile> {
  if (folder === null) return memoryFile()
  const file = await openFile(`${folder}/${prefix}-${name}`)
  return withOverflow({
    read: (at, to) => void file.read(to, { at }),
    write(at, from) {
      let count = 0
      try {
        count = file.write(from, { at })
      } catch (error) {
        const { name } = error as DOMException
        if (name !== "QuotaExceededError") throw error
      }
      if (count < from.length) throw new StorageFull("No space left")
    },
  })
}

async function openStore(setup: Setup, heart: Heart) {
  const { url, version } = setup.texlive
  const fetchObject = fetchFrom(url)
  const texlive = new Texlive(version, engineHash, (hash) => {
    heart.beat("loads")
    try {
      return fetchObject(hash)
    } finally {
      heart.beat("works")
    }
  })
  const { spill } = new Scratch(await scratchFile(setup, "files"), writtenBytes)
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
        send({ type: "go", id, changes }, changes)
        session?.passStarted()
      },
      limit(id, ms) {
        send({ type: "limit", id, ms: session?.limit(ms) ?? ms })
      },
      kill: (id) => send({ type: "kill", id }),
    },
    sleep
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
  const { store } = await openStore(setup, heart)
  let limit = snapshotMemory
  if (setup.folder !== null) {
    // Leaves room for the projects, which are in the same storage.
    const { quota = 0, usage = 0 } = await navigator.storage.estimate()
    limit = Math.min(snapshotBytes, (quota - usage) / 2)
  }
  const blocks = new Blocks(await scratchFile(setup, "blocks"), hash, limit)
  heart.beat("idle")
  return new PassRunner(
    hostOptions(store, host, heart),
    blocks,
    send,
    turn,
    heart
  )
}

onmessage = ({ data }: MessageEvent<Setup>) =>
  data.role === "session" ? runSession(data) : runPasses(data)

/**
 * The worker of a session has the only engine. Short-lived workers with the same
 * script run BibTeX and MakeIndex, and load files of TeX Live ahead of time. The
 * file name selects the policy in policy.ts.
 */
import { CompilerError, type CompilerErrorData } from "@unitex/compiler-api"
import create from "@unitex/tex-engine/luatex.mjs"
import { attach, marks } from "@unitex/tex-engine/protocol.mjs"
import { move, source } from "@unitex/tex-engine/sources.mjs"

import { loadObjects, type LoadRequest } from "./ahead-load.ts"
import { Heart } from "./heartbeat.ts"
import { checkpointFileInMemory } from "./limits.ts"
import type { Calls, CallName, Request, Response, Setup } from "./messages.ts"
import { formatHash } from "./pinned.ts"
import { runProgram, started, type Program, type Result } from "./program.ts"
import { References } from "./references.ts"
import { TexSession } from "./session.ts"
import { sha256 } from "./sha256.ts"
import startLua from "./start.lua?raw"
import { isStopped } from "./stop-signal.ts"
import { isInMemory, withCheckpointFile } from "./storage.ts"
import { fetchFrom, Texlive, TexliveError } from "./texlive.ts"
import * as text from "./text.ts"
import type { EngineBindings, StoreOptions } from "./types.ts"

const engineLua = import.meta.glob<string>(
  "../node_modules/@unitex/tex-engine/tex/*.lua",
  { query: "?raw", import: "default", eager: true }
)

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

async function hashOf(data: Uint8Array<ArrayBuffer>): Promise<string> {
  // Only pages that a browser trusts have the fast one.
  if (!globalThis.crypto?.subtle) return sha256(data)
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data))
  return Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("")
}

async function loadFormat(url: string): Promise<Uint8Array> {
  let detail = ""
  // What the browser kept can be damaged.
  for (const cache of ["default", "reload"] as const) {
    try {
      const response = await fetch(url, { cache })
      if (response.ok) {
        const data = new Uint8Array(await response.arrayBuffer())
        if ((await hashOf(data)) === formatHash) return data
        detail = "The format belongs to another engine"
      } else detail = `The server answered with ${response.status}`
    } catch {
      detail = "The server does not answer"
    }
  }
  throw new TexliveError(detail)
}

/** The file for checkpoints. It stays open for as long as the worker lives. */
async function openScratch(): Promise<{
  file: StoreOptions["file"]
  room: number
}> {
  const nothing: StorageEstimate = {}
  const estimate = navigator.storage?.estimate().catch(() => nothing)
  const { quota = 0, usage = 0 } = (await estimate) ?? nothing
  // The projects keep some space too.
  const room = Math.max(0, quota - usage) / 2
  return new Promise((resolve) => {
    void withCheckpointFile((file) => {
      const most = file && isInMemory(file) ? checkpointFileInMemory : Infinity
      resolve({ file, room: Math.min(room, most) })
      return new Promise<never>(() => {})
    })
  })
}

async function openTexlive({ ahead, texlive }: Setup, heart: Heart) {
  const stage = (name: string) =>
    new Promise<void>((resolve) =>
      ahead.addEventListener("message", ({ data }) => {
        if (data === name) resolve()
      })
    )
  const [index, start] = [stage("index"), stage("start")]
  ahead.start()
  await index
  const fetchObject = fetchFrom(texlive.url)
  const files = new Texlive(texlive.version, (hash, isAgain) => {
    heart.beat("loads")
    try {
      return fetchObject(hash, isAgain)
    } finally {
      heart.beat("works")
    }
  })
  heart.beat("loads")
  await start
  // The page's end closes with it.
  ahead.close()
  return files
}

async function openSession(setup: Setup, input: Calls["open"]["input"]) {
  const heart = new Heart((beat) => reply({ type: "beat", beat }))
  // Silence while it waits would count as a hang.
  heart.beat("loads")
  const now = Date.now
  // The engine could reach the network with it.
  Reflect.deleteProperty(globalThis, "WebSocket")
  const [wasm, format, scratch, texlive] = await Promise.all([
    load(setup.urls.engine),
    loadFormat(setup.format),
    openScratch(),
    openTexlive(setup, heart),
  ])
  const encoder = new TextEncoder()
  const lua = new Map([["start.lua", encoder.encode(startLua)]])
  for (const [path, text] of Object.entries(engineLua))
    lua.set(path.slice(path.lastIndexOf("/") + 1), encoder.encode(text))
  const bindings = { attach, marks, source, move } as EngineBindings
  const session = new TexSession(
    {
      parts: { create, bindings, wasm, format, lua, texlive, scratch },
      references: new References(texlive, startProgram),
      texlive,
      heart,
      now: () => now(),
      turn,
    },
    input
  )
  heart.beat("idle")
  return session
}

async function answer(
  session: TexSession,
  request: Exclude<Extract<Request, { id: number }>, { type: "open" }>
): Promise<Calls[CallName]["output"]> {
  switch (request.type) {
    case "compile": {
      const { signal, request: compile } = request.input
      const isOver = () => isStopped(signal)
      await session.compile(compile, isOver, (event) =>
        reply({ type: "event", event })
      )
      return null
    }
    case "export":
      return session.export(() => isStopped(request.input.signal))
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
  const detail = String((error as Error | undefined)?.stack ?? error)
  if (error instanceof TexliveError) {
    const missing = [{ kind: "toolchain" as const, name: "TeX Live" }]
    return { reason: "missing", detail: error.message, missing }
  }
  const isMemory = /out of memory|allocation/i.test(detail)
  return { reason: isMemory ? "memory" : "crash", detail }
}

function runSession(setup: Setup) {
  let opened: Promise<TexSession> | null = null
  onmessage = ({ data }: MessageEvent<Request>) => {
    if (data.type === "open") {
      opened = openSession(setup, data.input)
      opened.then(
        (session) => {
          reply({ type: "reply", id: data.id, output: null })
          session.prepare()
        },
        (error: unknown) =>
          reply({ type: "error", id: data.id, error: describe(error) })
      )
      return
    }
    // Never before the answer to `open`, and always in order.
    void opened!.then((session) => {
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
    reply({ type: "program", name: job.name }, [input.port2, port2])
    input.port1.postMessage(job)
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
  } else runSession(data)
}

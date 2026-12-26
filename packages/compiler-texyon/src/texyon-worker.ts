/**
 * The script of the session's worker. Texyon runs in another one inside it, so
 * ending this one ends both. Its file name is how a server knows which script
 * gets the policy in policy.ts.
 */
import { TexyonEngine } from "@texyon/wasm"
import { CompilerError, type CompilerErrorData } from "@unitex/compiler-api"

import type { AssetUrls } from "./assets.ts"
import { runBibtex } from "@unitex/bibtex"
import { readFromBundle } from "./bundle.ts"
import type { PackageState } from "./engine.ts"
import type { Calls, CallName, Request, Response } from "./messages.ts"
import { TexyonSession, type SessionTools } from "./session.ts"

const reply = postMessage as (
  response: Response,
  transfer: Transferable[]
) => void

/** Long enough for a slow server, and short enough to say so in time. */
const styleTimeoutMs = 10_000

function toolsFor(urls: AssetUrls, bundleUrl: string | null): SessionTools {
  let bibtex: Promise<WebAssembly.Module> | null = null
  let packagesReady: Promise<void> = Promise.resolve()
  return {
    now: () => performance.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    packagesReady: () => packagesReady,
    async startEngine(main) {
      const packages: PackageState = {
        index: bundleUrl ? "loading" : "none",
        unread: new Set(),
      }
      let ready!: () => void
      packagesReady = new Promise((resolve) => (ready = resolve))
      const engine = await TexyonEngine.create({
        workerUrl: urls.engine,
        moduleUrl: urls.module,
        packUrl: urls.pack,
        ...(bundleUrl && { bundleUrl }),
        primary: main,
        raster: true,
        // The engine says these things only in its log.
        onLog({ message }) {
          const unread = /^could not read (.+) from the bundle/.exec(message)
          if (unread) packages.unread.add(unread[1]!)
          else if (message.startsWith("could not load the bundle index")) {
            packages.index = "unreachable"
            ready()
          } else if (message.startsWith("bundle ready")) {
            packages.index = "ready"
            ready()
          }
        },
      })
      return { engine, packages }
    },
    async bibtex(files) {
      bibtex ??= WebAssembly.compileStreaming(fetch(urls.bibtex))
      return runBibtex(await bibtex, files)
    },
    async style(name) {
      const url = urls.styles[name]
      if (!url) return bundleUrl ? readFromBundle(bundleUrl, name) : null
      const signal = AbortSignal.timeout(styleTimeoutMs)
      const response = await fetch(url, { signal })
      if (!response.ok) throw new Error(`${response.status} for ${url}`)
      return new Uint8Array(await response.arrayBuffer())
    },
  }
}

let session: TexyonSession | null = null

async function answer(
  request: Extract<Request, { id: number }>
): Promise<Calls[CallName]["output"]> {
  if (request.type === "open") {
    const { files, main, urls, bundleUrl } = request.input
    session = new TexyonSession(files, main, toolsFor(urls, bundleUrl))
    await session.start()
    return null
  }
  const { type, input } = request
  switch (type) {
    case "compile":
      await session!.compile(input, (event) =>
        reply({ type: "event", event }, bitmapsOf(event))
      )
      return null
    case "export":
      return session!.export()
    case "sourceToPage":
      return session!.sourceToPage(input)
    case "pageToSource":
      return session!.pageToSource(input)
    case "commands":
      return session!.commands()
    case "drawPages":
      return session!.drawPages(input.pages, input.scale)
    case "prepare":
      await session!.prepare(input)
      return null
  }
}

/** The page owns them from now on. */
function bitmapsOf(value: unknown): Transferable[] {
  if (value instanceof ImageBitmap) return [value]
  if (value instanceof Uint8Array) return []
  if (typeof value !== "object" || value === null) return []
  return Object.values(value).flatMap(bitmapsOf)
}

function describe(error: unknown): CompilerErrorData {
  if (error instanceof CompilerError) return error.data
  const detail = String(error)
  const isMemory = /out of memory|allocation/i.test(detail)
  return { reason: isMemory ? "memory" : "crash", detail }
}

onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === "update") return session!.update(data.changes)
  if (data.type === "cancel") return session!.cancel()
  const { id } = data
  answer(data).then(
    (output) => reply({ type: "reply", id, output }, bitmapsOf(output)),
    (error: unknown) => reply({ type: "error", id, error: describe(error) }, [])
  )
}

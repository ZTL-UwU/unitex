/**
 * The script of the worker. Its file name is how a server knows which script
 * gets the policy in policy.ts.
 */
import { Engine } from "./engine.ts"
import type { Replies, Request, Response } from "./messages.ts"

// There are no types for the inside of a worker next to those of a page.
const reply = postMessage as (response: Response) => void

let engine: Engine | null = null

/** What Rust printed when it gave up. The error itself says only "unreachable". */
let panic = ""
const print = console.error
console.error = (...items: unknown[]) => {
  panic = items.map(String).join(" ")
  print(...items)
}

async function answer(request: Request): Promise<Replies[Request["type"]]> {
  if (request.type === "start") {
    engine = await Engine.start(request.module, request.fonts)
    return null
  }
  if (!engine) throw new Error("The engine has not started")
  if (request.type === "fonts") {
    await engine.setExtraFonts(request.fonts)
    return null
  }
  if (request.type === "packages") return engine.addPackages(request.archives)
  return engine.build(request)
}

onmessage = ({ data }: MessageEvent<Request>) => {
  answer(data).then(
    (value) => reply({ value }),
    (error: unknown) => {
      const detail = panic.split("\n\nStack:")[0] || String(error)
      // Rust cannot hold more than 2 GiB in one piece.
      const isMemory = /capacity overflow|memory allocation/.test(panic)
      reply({ error: { reason: isMemory ? "memory" : "crash", detail } })
    }
  )
}

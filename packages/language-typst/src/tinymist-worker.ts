/**
 * The script of the worker. Its file name is how a server knows which script
 * gets the policy in policy.ts.
 */
import { Engine } from "./engine.ts"
import type { FromWorker, ToWorker } from "./messages.ts"

// There are no types for the inside of a worker next to those of a page.
const send = postMessage as (message: FromWorker) => void

/** What Rust printed when it gave up. The error itself says only "unreachable". */
let panic = ""
console.error = (...items: unknown[]) => void (panic = items.map(String).join())
// Tinymist prints every step. Nobody reads it here.
console.log = console.info = console.debug = console.warn = () => {}

const crash = (error: unknown) =>
  send({
    type: "crash",
    detail: panic.split("\n\nStack:")[0] || String(error),
  })

let engine: Engine | null = null

function take(message: ToWorker): void {
  if (message.type === "start") {
    engine = new Engine(message.module, {
      onWatch: (watching) => send({ type: "watch", watching }),
      onPackage: (name) => send({ type: "package", name }),
    })
    return
  }
  const running = engine
  if (!running) throw new Error("Tinymist has not started")
  switch (message.type) {
    case "notify":
      return running.notify(message.method, message.params)
    case "package": {
      const { name, archive } = message
      running.addPackage(name, archive).then((problem) => {
        if (problem) send({ type: "bad-package", name, problem })
      }, crash)
      return
    }
    case "request": {
      const { id, method, params } = message
      running.request(method, params).then(
        (answer) => {
          const { memoryBytes } = running
          send({ type: "answer", id, answer, memoryBytes })
        },
        (error: unknown) => {
          // After a panic, nothing works any more.
          if (error instanceof WebAssembly.RuntimeError) crash(error)
          else send({ type: "refusal", id, detail: String(error) })
        }
      )
    }
  }
}

onmessage = ({ data }: MessageEvent<ToWorker>) => {
  try {
    take(data)
  } catch (error) {
    crash(error)
  }
}
addEventListener("unhandledrejection", (event) => {
  event.preventDefault()
  crash(event.reason)
})
addEventListener("error", (event) => {
  event.preventDefault()
  crash(event.error)
})

// A language server that does what the text of the last document says.
import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"

const [log, start = ""] = process.argv.slice(2)
const note = (value) => appendFileSync(log, `${JSON.stringify(value)}\n`)
note({ started: process.pid, variables: Object.keys(process.env) })
process.on("SIGTERM", () => {})
if (start === "crash") process.exit(3)

const send = (message, { cut = false } = {}) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }))
  const head = `Content-Type: x\r\nContent-Length: ${body.length}\r\n\r\n`
  const all = Buffer.concat([Buffer.from(head), body])
  if (!cut) return process.stdout.write(all)
  let at = 0
  const next = () => {
    if (at < all.length) process.stdout.write(all.subarray(at, ++at), next)
  }
  next()
}

let text = ""
const answers = {
  initialize: () => ({ serverInfo: { version: "1.2.3" } }),
  "textDocument/completion": () => ({ items: [{ label: text }] }),
}
function receive({ id, method, params, error }) {
  if (start === "refuse") return send({ id, error: { code: 1, message: "No" } })
  if (method !== "initialize") note({ id, method, error })
  if (method === "textDocument/didOpen") text = params.textDocument.text
  if (method !== "textDocument/completion") {
    if (id && answers[method]) send({ id, result: answers[method]() })
    return
  }
  const [mode, count] = text.split(" ")
  if (mode === "crash") process.exit(3)
  else if (mode === "hang") return
  else if (mode === "deaf") process.stdin.pause()
  else if (mode === "nonsense") process.stdout.write("Hello\r\n\r\n")
  else if (mode === "endless") process.stdout.write("x".repeat(100_000))
  else if (mode === "long")
    process.stdout.write(`Content-Length: ${count}\r\n\r\n`)
  else if (mode === "refuse") send({ id, error: { code: 1, message: "No" } })
  else {
    if (mode === "ask") {
      const uri = "https://example.com"
      send({ id: "a", method: "window/showDocument", params: { uri } })
      send({ id: 7, method: "workspace/executeCommand", params: {} })
      send({ method: "window/logMessage", params: { message: "x" } })
    }
    if (mode === "child") {
      const wait = "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"
      const child = spawn(process.execPath, ["-e", wait], { stdio: "inherit" })
      note({ started: child.pid })
    }
    send({ id, result: answers[method]() }, { cut: mode === "cut" })
  }
}

let data = Buffer.alloc(0)
process.stdin.on("end", () => process.exit(1))
process.stdin.on("data", (chunk) => {
  data = Buffer.concat([data, chunk])
  for (;;) {
    const end = data.indexOf("\r\n\r\n")
    if (end < 0) return
    const until = end + 4 + Number(/\d+/.exec(data.toString("latin1", 0, end)))
    if (data.length < until) return
    const message = JSON.parse(data.toString("utf8", end + 4, until))
    data = data.subarray(until)
    receive(message)
  }
})

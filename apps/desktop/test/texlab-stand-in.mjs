// In place of TexLab, for computers without it. Knows three commands.
import { appendFileSync, readdirSync } from "node:fs"

const { pid, env } = process
const note = (value) => appendFileSync("notes", `${JSON.stringify(value)}\n`)
note({ pid, cwd: process.cwd(), files: readdirSync("."), env })

const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message })
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  )
}

function answer(method, { textDocument, position }) {
  if (method === "initialize") return { serverInfo: { version: "5.26.0" } }
  if (method === "textDocument/hover") {
    const end = { ...position, character: position.character + 1 }
    const contents = { kind: "plaintext", value: "From <b>TexLab</b>" }
    return { contents, range: { start: position, end } }
  }
  const { line, character } = position
  const before = text.split("\n")[line].slice(0, character)
  const start = { line, character: before.search(/[a-z]*$/) }
  const items = ["alpha", "fromtexlab", "mine"].map((label) => ({
    label,
    kind: 3,
    detail: label === "mine" ? "user-defined" : "some.sty",
    textEdit: { newText: label, range: { start, end: position } },
    command: { command: "texlab.build", arguments: [textDocument] },
  }))
  return { isIncomplete: true, items }
}

let text = ""
let data = Buffer.alloc(0)
process.stdin.on("end", () => process.exit())
process.stdin.on("data", (chunk) => {
  data = Buffer.concat([data, chunk])
  for (;;) {
    const end = data.indexOf("\r\n\r\n")
    if (end < 0) return
    const until = end + 4 + Number(/\d+/.exec(data.toString("latin1", 0, end)))
    if (data.length < until) return
    const message = JSON.parse(data.toString("utf8", end + 4, until))
    data = data.subarray(until)
    note(message)
    if (message.method === "textDocument/didOpen") {
      text = message.params.textDocument.text
    }
    if (message.id === undefined) continue
    const result = answer(message.method, message.params)
    // Time for more questions to arrive.
    setTimeout(() => send({ id: message.id, result }), 20)
  }
})

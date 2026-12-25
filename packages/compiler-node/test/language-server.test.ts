import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import {
  LanguageServer,
  type LanguageServerOptions,
} from "../src/language-server.ts"
import { temporaryFolder } from "./harness.ts"

const script = fileURLToPath(
  new URL("./stand-ins/language-server.mjs", import.meta.url)
)

type Options = Partial<LanguageServerOptions> & { start?: string }
const open: LanguageServer[] = []
function start({ start = "", ...options }: Options = {}) {
  const cwd = temporaryFolder()
  const log = join(cwd, "log")
  const server = new LanguageServer({
    name: "Stand-in",
    command: {
      program: process.execPath,
      args: [script, log, start],
      cwd,
      env: { ONLY: "this" },
    },
    accepts: (version) => version === "1.2.3",
    ...options,
    limits: { pausesMs: [10, 10], ...options.limits },
  })
  open.push(server)
  const notes = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  return {
    server,
    notes,
    /** The processes that there were. */
    pids: () =>
      notes().flatMap(({ started }) => (started ? [Number(started)] : [])),
    /** The label that comes back, which is the text. */
    async ask(text: string) {
      if (!(await server.isReady())) return "not ready"
      const uri = "untitled:a"
      server.notify("textDocument/didOpen", { textDocument: { uri, text } })
      const answer = (await server.request("textDocument/completion", {
        textDocument: { uri },
      })) as { items: { label: string }[] } | null
      return answer && answer.items[0]!.label
    },
  }
}

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let warnings: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warnings = vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()))
  vi.restoreAllMocks()
})

test("speaks the protocol, in pieces of any size", async () => {
  const { ask, notes } = start({ settings: { a: 1 } })
  const texts = ["plain", "cut é𝒳中", "x".repeat(300_000)]
  for (const text of texts) expect(await ask(text)).toBe(text)
  expect(await Promise.all([ask("one"), ask("two")])).toEqual(["one", "two"])
  expect(await ask("refuse")).toBeNull()
  expect(await ask("still there")).toBe("still there")
  const [first, ...messages] = notes()
  expect(first!.variables).toContain("ONLY")
  expect(first!.variables).not.toContain("HOME")
  expect(messages.slice(0, 2).map(({ method }) => method)).toEqual([
    "initialized",
    "workspace/didChangeConfiguration",
  ])
  expect(warnings).not.toHaveBeenCalled()
})

test("refuses what the server asks for", async () => {
  const { ask, notes } = start()
  expect(await ask("ask")).toBe("ask")
  await ask("next")
  const refused = notes().filter(({ error }) => error)
  expect(refused.map(({ id }) => id)).toEqual(["a", 7])
  expect(refused[0]!.error).toMatchObject({ code: -32601 })
})

test.each([
  ["crash", "It ended with 3"],
  ["hang", "No answer to textDocument/completion"],
  ["nonsense", "No length"],
  ["endless", "No header"],
  ["long 3000001", "Too long a message"],
])("starts again after %s, a few times", async (text, reason) => {
  const limits = { messageBytes: 3_000_000, answerMs: 700 }
  const { server, ask, pids } = start({ limits })
  expect(await ask("fine")).toBe("fine")
  for (let round = 1; round <= 3; round++) {
    expect(await ask(text)).toBeNull()
    // Until the pause is over.
    expect(await ask("fine")).toBe("not ready")
    if (round < 3) await expect.poll(() => ask("fine")).toBe("fine")
    expect(warnings.mock.calls.at(-1)![0]).toContain(reason)
  }
  await new Promise((done) => setTimeout(done, 100))
  expect(await server.isReady()).toBe(false)
  expect(pids()).toHaveLength(3)
  expect(pids().filter(isRunning)).toEqual([])
  expect(warnings).toHaveBeenCalledTimes(3)
})

test("gives up on one that never starts", async () => {
  const crashing = start({ start: "crash" })
  await expect.poll(() => warnings.mock.calls.length).toBe(3)
  expect(await crashing.ask("x")).toBe("not ready")
  expect(crashing.pids()).toHaveLength(3)

  const missing = start({
    command: { program: "/none/server", args: [], cwd: "/", env: {} },
  })
  expect(await missing.ask("x")).toBe("not ready")
  await expect.poll(() => warnings.mock.calls.length).toBe(6)

  const refusing = start({ start: "refuse" })
  expect(await refusing.ask("x")).toBe("not ready")
  await expect.poll(() => warnings.mock.calls.length).toBe(9)
  expect(refusing.pids().filter(isRunning)).toEqual([])
})

test("never fails for its caller, even if it cannot start at once", async () => {
  // Node throws this instead of telling it later.
  const args = ["\0"]
  const { server } = start({
    command: { program: process.execPath, args, cwd: "/", env: {} },
  })
  expect(await server.isReady()).toBe(false)
  expect(await server.request("textDocument/hover", {})).toBeNull()
  await expect.poll(() => warnings.mock.calls.length).toBe(3)
  expect(warnings.mock.calls.at(-1)![0]).toContain("stays away")
})

test("does not start again once it is closed", async () => {
  const { server, ask, pids } = start({ limits: { pausesMs: [100] } })
  expect(await ask("crash")).toBeNull()
  await expect.poll(() => warnings.mock.calls.length).toBe(1)
  await server.close()
  await new Promise((done) => setTimeout(done, 200))
  expect(pids()).toHaveLength(1)
})

test("does not use a version that we do not know", async () => {
  const { server, ask, pids } = start({ accepts: () => false })
  expect(await ask("x")).toBe("not ready")
  await expect.poll(() => pids().filter(isRunning)).toEqual([])
  expect(warnings).toHaveBeenCalledOnce()
  expect(await server.isReady()).toBe(false)
})

test("does not pile up what the server leaves unread", async () => {
  const { server, ask } = start({ limits: { messageBytes: 200_000 } })
  const answer = ask("deaf")
  await server.isReady()
  await new Promise((done) => setTimeout(done, 200))
  for (let i = 0; i < 20; i++) {
    server.notify("textDocument/didClose", { padding: "x".repeat(50_000) })
  }
  expect(await answer).toBeNull()
  expect(warnings.mock.calls[0]![0]).toContain("does not read its input")
})

test("ends with everything it started", async () => {
  const { server, ask, pids } = start()
  expect(await ask("child")).toBe("child")
  const running = pids()
  expect(running.filter(isRunning)).toHaveLength(2)
  // It does not answer this, however fast it is.
  const textDocument = { uri: "untitled:a", text: "deaf" }
  server.notify("textDocument/didOpen", { textDocument })
  const answer = server.request("textDocument/completion", { textDocument })
  await server.close()
  expect(running.filter(isRunning)).toEqual([])
  expect(await answer).toBeNull()
  expect(await ask("x")).toBe("not ready")
  expect(warnings).not.toHaveBeenCalled()
})

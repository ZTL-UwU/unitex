import type { StdioOptions } from "node:child_process"

import {
  startCommand,
  type Command,
  type RunningCommand,
} from "./run-command.ts"
import { frame, messageReader } from "./message-reader.ts"

export {
  buildEnvironment,
  findProgram,
  programFolders,
  realPath,
} from "./environment.ts"

/**
 * All that we ask of a language server, besides starting it. Others can build,
 * format, or change files.
 */
type Question = "textDocument/completion" | "textDocument/hover"
type Notice = "textDocument/didOpen" | "textDocument/didClose"

export interface LanguageServerOptions {
  /** For messages in the log. */
  name: string
  command: Command
  initializationOptions?: object
  /** Its configuration, which it gets once it has started. */
  settings?: object
  /** Whether we know how this version works. It is not used otherwise. */
  accepts(version: string): boolean
  limits?: Partial<typeof defaultLimits>
}

const defaultLimits = {
  /** Of one message, and of what the server has not read yet. */
  messageBytes: 32 * 1024 * 1024,
  /** A server that takes longer for an answer counts as crashed. */
  answerMs: 10_000,
  /** Before each new start after a crash. There are no more than these. */
  pausesMs: [1_000, 5_000, 30_000] as readonly number[],
}

interface Run extends RunningCommand {
  /** Who waits for an answer. */
  waiting: Map<unknown, (answer: unknown) => void>
  /** Why we ended it, if we did. */
  problem: string | null
  /** After what the end of the process leads to. */
  over: Promise<void>
}

/**
 * A language server in a process of its own, over its standard input and
 * output. It starts at once. When it crashes, it starts again after a pause, and
 * after a few times it stays away. Nothing here ever fails for the caller: there
 * are just no answers.
 *
 * It gets no answer to what it asks of us, such as to run a command or to open
 * a document, and it cannot change files through us either.
 */
export class LanguageServer {
  readonly #options: LanguageServerOptions
  readonly #limits: typeof defaultLimits
  #run: Run | null = null
  #isReady: Promise<boolean>
  #restarts = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #isClosed = false
  #lastId = 0

  constructor(options: LanguageServerOptions) {
    this.#options = options
    this.#limits = { ...defaultLimits, ...options.limits }
    this.#isReady = this.#start()
  }

  /** Waits while it starts. False if it does not run now. */
  isReady(): Promise<boolean> {
    return this.#isReady
  }

  /** Null if there is no answer. Only for a server that is ready. */
  request(method: Question, params: object): Promise<unknown> {
    return this.#request(method, params)
  }

  notify(method: Notice, params: object): void {
    this.#send({ method, params })
  }

  /** Ends it and everything it started, at once. Waits until that is done. */
  async close(): Promise<void> {
    this.#isClosed = true
    this.#isReady = Promise.resolve(false)
    clearTimeout(this.#timer)
    this.#run?.stop()
    await this.#run?.over
  }

  async #start(): Promise<boolean> {
    let command: RunningCommand
    try {
      // What it writes to its log can name files, and what is in them.
      const stdio: StdioOptions = ["pipe", "pipe", "ignore"]
      command = startCommand(this.#options.command, stdio)
    } catch (error) {
      this.#startLater(String(error))
      return false
    }
    const { child, ended } = command
    const run: Run = {
      ...command,
      waiting: new Map(),
      problem: null,
      over: ended.then(
        (code) => this.#ended(run, `It ended with ${code}`),
        (error: unknown) => this.#ended(run, String(error))
      ),
    }
    this.#run = run
    const read = messageReader(
      (message) => this.#receive(run, message),
      this.#limits.messageBytes
    )
    child.stdout?.on("data", (chunk: Uint8Array) => {
      if (run.problem !== null) return
      try {
        read(chunk)
      } catch (error) {
        this.#fail(run, String(error))
      }
    })
    // It has ended then, which `ended` tells.
    child.stdin?.on("error", () => {})

    const answer = (await this.#request("initialize", {
      processId: process.pid,
      clientInfo: { name: "unitex" },
      rootUri: null,
      capabilities: { general: { positionEncodings: ["utf-16"] } },
      initializationOptions: this.#options.initializationOptions,
    })) as { serverInfo?: { version?: unknown } } | null
    if (answer === null) {
      this.#fail(run, "It did not start")
      return false
    }
    const version = String(answer.serverInfo?.version)
    if (!this.#options.accepts(version)) {
      this.#restarts = Infinity
      this.#fail(run, `Version ${version} is not supported`)
      return false
    }
    this.#send({ method: "initialized", params: {} })
    this.#send({
      method: "workspace/didChangeConfiguration",
      params: { settings: this.#options.settings ?? {} },
    })
    return true
  }

  #ended(run: Run, reason: string) {
    this.#run = null
    this.#isReady = Promise.resolve(false)
    for (const answer of run.waiting.values()) answer(null)
    this.#startLater(run.problem ?? reason)
  }

  #startLater(reason: string) {
    if (this.#isClosed) return
    const pause = this.#limits.pausesMs[this.#restarts++]
    const next = pause === undefined ? "stays away" : "starts again"
    const { name } = this.#options
    console.warn(`${name} failed and ${next}: ${reason}`)
    if (pause === undefined) return
    this.#timer = setTimeout(() => {
      this.#isReady = this.#start()
    }, pause)
  }

  #fail(run: Run, problem: string) {
    run.problem ??= problem
    run.stop()
  }

  #request(method: string, params: object): Promise<unknown> {
    const run = this.#run
    if (!run) return Promise.resolve(null)
    const id = ++this.#lastId
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.#fail(run, `No answer to ${method}`),
        this.#limits.answerMs
      )
      run.waiting.set(id, (answer) => {
        clearTimeout(timer)
        run.waiting.delete(id)
        resolve(answer)
      })
      this.#send({ id, method, params })
    })
  }

  #receive(run: Run, message: unknown) {
    if (typeof message !== "object" || message === null) return
    const { id, method, result } = message as Record<string, unknown>
    if (method === undefined) run.waiting.get(id)?.(result ?? null)
    else if (id !== undefined) {
      const error = { code: -32601, message: "Not supported" }
      this.#send({ id, error })
    }
  }

  #send(message: object) {
    const stdin = this.#run?.child.stdin
    if (!stdin?.writable) return
    stdin.write(frame({ jsonrpc: "2.0", ...message }))
    if (stdin.writableLength > this.#limits.messageBytes) {
      this.#fail(this.#run!, "It does not read its input")
    }
  }
}

import { setTimeout as sleep } from "node:timers/promises"

import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider"
import {
  createProject,
  openProject,
  type NewFile,
  type ProjectId,
} from "@unitex/project-model"
import {
  closeReasonOf,
  SOURCE_DOCUMENT,
  syncPath,
  type CloseReason,
} from "@unitex/server-api"
import { vi } from "vitest"
import { WebSocket, type ClientOptions } from "ws"
import * as Y from "yjs"

import type { Browser, Person } from "./server.ts"

/** What a client makes of the project model to fill a new project. */
export function firstContent(
  text = "Hello",
  more: NewFile[] = []
): Uint8Array<ArrayBuffer> {
  const made = createProject({
    target: { language: "latex", engine: "xelatex", texlive: "2026" },
    main: "main.tex",
    files: [{ path: "main.tex", text }, ...more],
  })
  if (!made.ok) throw new Error(made.problem.type)
  return new Uint8Array(Y.encodeStateAsUpdate(made.project.doc))
}

export async function newProject(
  { client }: Pick<Person, "client">,
  text?: string,
  more?: NewFile[]
): Promise<ProjectId> {
  const { id } = await client.createProject({ body: { name: "Paper" } })
  await client.fillProject({
    params: { project: id },
    body: firstContent(text, more),
  })
  return id
}

export const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 10_000, interval: 10 })

/** A WebSocket as this browser would open it. */
export const socketsOf = (browser: Pick<Browser, "cookies" | "origin">) =>
  class extends WebSocket {
    constructor(url: string, options: ClientOptions = {}) {
      const cookies = [...browser.cookies].map((pair) => pair.join("="))
      super(url, {
        headers: { origin: browser.origin, cookie: cookies.join("; ") },
        ...options,
      })
    }
  }

/** Without a queue, see `syncPath`. */
class Socket extends HocuspocusProviderWebsocket {
  override send(message: unknown): void {
    if (this.webSocket?.readyState === WebSocket.OPEN) super.send(message)
  }
}

/** The client of `@hocuspocus/provider`, as the app will use it. */
export function connect(
  server: string,
  browser: Pick<Browser, "cookies" | "origin">,
  project: ProjectId,
  /** An offline copy. */
  doc = new Y.Doc()
) {
  const closed: CloseReason[] = []
  const socket = new Socket({
    url: server + syncPath(project),
    WebSocketPolyfill: socketsOf(browser),
    delay: 50,
    minDelay: 50,
    maxDelay: 200,
  })
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: SOURCE_DOCUMENT,
    document: doc,
  })
  provider.attach()
  // Not as an option, because the provider calls that one twice.
  provider.on("close", ({ event }: { event: { code: number } }) => {
    // This side closed it.
    if (event.code === 1005) return
    const reason = closeReasonOf(event.code)
    closed.push(reason)
    // Coming back changes nothing about the others.
    if (reason !== "try-again") socket.disconnect()
  })
  const client = {
    doc,
    provider,
    /** Why the server ended the connection, each time. */
    closed,
    async connect() {
      // Until the old connection is gone, `connect` would do nothing.
      while (socket.status === WebSocketStatus.Connected) await sleep(5)
      void socket.connect()
    },
    disconnect: () => socket.disconnect(),
    destroy() {
      provider.destroy()
      socket.destroy()
    },
    project() {
      const opened = openProject(doc)
      if (!opened.ok) throw new Error(opened.problem.type)
      return opened.project
    },
    main(): Y.Text {
      const file = client.project().fileAt("main.tex")
      if (file?.kind !== "text") throw new Error("There is no main.tex")
      return file.text
    },
    text: () => client.main().toString(),
    /** The server has acknowledged everything. */
    saved: () =>
      eventually(() => {
        if (provider.unsyncedChanges || !provider.synced) {
          throw new Error(`${provider.unsyncedChanges} edits are not saved`)
        }
      }),
  }
  return client
}

/** Two round trips and more, for what must not happen. */
export const aWhile = () => sleep(300)

/** An edit, as one message has it. */
export const changesOf = (doc: Y.Doc, change: () => void): Uint8Array => {
  const before = Y.encodeStateVector(doc)
  change()
  return Y.encodeStateAsUpdate(doc, before)
}

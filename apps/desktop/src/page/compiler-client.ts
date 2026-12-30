import {
  CompilerError,
  isLastEvent,
  type BuildOptions,
  type CompileEvent,
  type CompilerDriver,
  type PageLocation,
  type Session,
  type SessionRequest,
  type SessionResponse,
  type SourceLocation,
} from "@unitex/compiler-api"
import { readSynctex, type Synctex } from "@unitex/compiler-node/synctex"
import type {
  FileChange,
  ProjectPath,
  ProjectSnapshot,
} from "@unitex/project-model"

import type { Compilers, Desktop } from "../messages.ts"
import type { ProjectKey } from "../project-key.ts"

type Bridge = Pick<Desktop, "callCompiler" | "onCompilerSaid">
type Reply = Extract<SessionResponse, { type: "reply" }>
type Values = { [It in Reply as It["method"]]: It["value"] }

/** What a request waits for. A compile gets events, the others one reply. */
interface Waiting {
  reply(value: unknown): void
  event(event: CompileEvent): void
  fail(error: CompilerError): void
}

/** Speaks with the compilers that the main process runs. One for the page. */
export function connectCompilers(bridge: Bridge) {
  const waiting = new Map<number, Waiting>()
  let lastId = 0

  bridge.onCompilerSaid((response) => {
    const asked = waiting.get(response.id)
    if (!asked) return
    if (response.type === "event") {
      if (isLastEvent(response.event)) waiting.delete(response.id)
      return asked.event(response.event)
    }
    waiting.delete(response.id)
    if (response.type === "reply") asked.reply(response.value)
    else asked.fail(new CompilerError(response.error))
  })

  function send(project: ProjectKey, call: SessionRequest, isPast = false) {
    const message = { project, call, ...(isPast && { isPast }) }
    bridge.callCompiler(message).catch((error: unknown) => {
      console.error(error)
      if (!("id" in call)) return
      const asked = waiting.get(call.id)
      waiting.delete(call.id)
      asked?.fail(new CompilerError({ reason: "crash", detail: `${error}` }))
    })
  }

  /** `make` puts the new ID into the call. */
  const ask = <Method extends Reply["method"]>(
    project: ProjectKey,
    make: (id: number) => Extract<SessionRequest, { type: Method }>,
    isPast = false
  ) =>
    new Promise<Values[Method]>((resolve, reject) => {
      const id = ++lastId
      waiting.set(id, {
        reply: (value) => resolve(value as Values[Method]),
        event: () => {},
        fail: reject,
      })
      send(project, make(id), isPast)
    })

  function open(
    project: ProjectKey,
    driver: string,
    hasSynctex: boolean,
    isPast: boolean,
    snapshot: ProjectSnapshot,
    options: BuildOptions
  ): Promise<Session> {
    const session = ++lastId
    const paths = new Set(snapshot.files.map(({ path }) => path))
    /** Of the latest preview. Read when someone first jumps. */
    let synctex: (() => Promise<Synctex | null>) | null = null
    let closing: Promise<void> | null = null

    const jumps: Pick<Session, "sourceToPage" | "pageToSource"> = {
      sourceToPage: async (location: SourceLocation) =>
        (await synctex?.())?.sourceToPage(location) ?? [],
      pageToSource: async (location: PageLocation) =>
        (await synctex?.())?.pageToSource(location) ?? null,
    }
    return ask(
      project,
      (id) => ({
        type: "open",
        id,
        session,
        driver,
        project: snapshot,
        options,
      }),
      isPast
    ).then(() => ({
      update(changes: FileChange[]) {
        for (const { type, path } of changes) {
          if (type === "write") paths.add(path)
          else paths.delete(path)
        }
        send(project, { type: "update", session, changes })
      },
      compile(request) {
        const id = ++lastId
        const files = [...paths]
        const queue = new Queue<CompileEvent>()
        waiting.set(id, {
          reply: () => {},
          event(event) {
            if (event.type === "preview" && event.output.kind === "pdf") {
              synctex = jumpsOf(event.output.synctex, files)
            }
            queue.push(event)
            if (isLastEvent(event)) queue.end()
          },
          fail: (error) => queue.end(error),
        })
        send(project, { type: "compile", id, session, request })
        return queue
      },
      export: (format) =>
        ask(project, (id) => ({ type: "export", id, session, format })),
      cancel: () => send(project, { type: "cancel", session }),
      close: () =>
        (closing ??= ask(project, (id) => ({
          type: "close",
          id,
          session,
        })).then(() => {})),
      ...(hasSynctex && jumps),
    }))
  }

  return (
    project: ProjectKey,
    { id: driver, language, hasSynctex }: Compilers["compilers"][number],
    /** For older states: see `callCompiler` in the messages. */
    isPast = false
  ): CompilerDriver => ({
    id: driver,
    language,
    probe: () => ask(project, (id) => ({ type: "probe", id, driver })),
    open: (snapshot, options) =>
      open(project, driver, hasSynctex, isPast, snapshot, options),
  })
}

function jumpsOf(
  synctex: { data: Uint8Array; root: string } | undefined,
  files: ProjectPath[]
): (() => Promise<Synctex | null>) | null {
  if (!synctex) return null
  let reading: Promise<Synctex | null> | null = null
  return () =>
    (reading ??= readSynctex(synctex.data, {
      root: synctex.root,
      files,
    }).catch((error: unknown) => {
      console.warn("Jumps do not work:", error)
      return null
    }))
}

/** Events that wait until someone reads them. */
class Queue<T> implements AsyncIterable<T> {
  readonly #items: T[] = []
  #ended: { error?: Error } | null = null
  #wake = () => {}

  push(item: T) {
    this.#items.push(item)
    this.#wake()
  }

  end(error?: Error) {
    this.#ended = { error }
    this.#wake()
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const item = this.#items.shift()
      if (item !== undefined) yield item
      else if (this.#ended?.error) throw this.#ended.error
      else if (this.#ended) return
      else await new Promise<void>((resolve) => (this.#wake = resolve))
    }
  }
}

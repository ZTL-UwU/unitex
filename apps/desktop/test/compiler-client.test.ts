import type { CompileEvent, SessionResponse } from "@unitex/compiler-api"
import { readSynctex } from "@unitex/compiler-node/synctex"
import {
  projectPath,
  type Bytes,
  type ProjectSnapshot,
} from "@unitex/project-model"
import { beforeEach, expect, test, vi } from "vitest"

import type { Input } from "../src/messages.ts"
import { projectKeySchema } from "../src/project-key.ts"
import { connectCompilers } from "../src/page/compiler-client.ts"

vi.mock("@unitex/compiler-node/synctex", () => ({
  readSynctex: vi.fn(() =>
    Promise.resolve({ sourceToPage: () => [], pageToSource: () => null })
  ),
}))

const project = projectKeySchema.parse(crypto.randomUUID())
const compiler = {
  id: "latexmk",
  name: "latexmk",
  language: "latex",
  hasSynctex: true,
} as const
const main = projectPath("main.tex")
const added = projectPath("added.tex")
const removed = projectPath("removed.tex")
const file = (path: typeof main) => ({
  path,
  content: { kind: "text" as const, text: "" },
})
const snapshot: ProjectSnapshot = {
  requirement: { language: "latex", engine: "pdflatex", texlive: "2026", main },
  files: [file(main), file(removed)],
}
const options = { shellEscape: false, clean: false, timeoutMs: 1000 }

type Call = Input<"callCompiler">["call"]
let calls: Call[]
let say: (response: SessionResponse) => void
const connect = (callCompiler?: () => Promise<undefined>) =>
  connectCompilers({
    callCompiler: ({ call }) => {
      calls.push(call as Call)
      if (call.type === "open") {
        queueMicrotask(() =>
          say({ type: "reply", id: call.id, method: "open", value: [] })
        )
      }
      return callCompiler?.() ?? Promise.resolve(undefined)
    },
    onCompilerSaid(listener) {
      say = listener
      return () => {}
    },
  })(project, compiler)
const last = <Type extends Call["type"]>(type: Type) =>
  calls.findLast((call) => call.type === type) as Extract<Call, { type: Type }>
async function collect(events: AsyncIterable<CompileEvent>) {
  const all: CompileEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

beforeEach(() => {
  calls = []
  vi.mocked(readSynctex).mockClear()
})

test("cancels the build of its session, which then ends", async () => {
  const session = await connect().open(snapshot, options)
  const events = session.compile({ type: "live", revision: 1 } as never)
  const read = collect(events)
  session.cancel()
  expect(last("cancel").session).toBe(last("open").session)
  const event = { type: "cancelled" } as unknown as CompileEvent
  say({ type: "event", id: last("compile").id, event })
  await expect(read).resolves.toEqual([event])
})

test("knows the files of the moment of the build when someone jumps", async () => {
  const session = await connect().open(snapshot, options)
  session.update([
    { type: "write", ...file(added) },
    { type: "delete", path: removed },
  ])
  void collect(session.compile({} as never))
  const synctex = { data: new Uint8Array(1) as Bytes, root: "/build" }
  const output = { kind: "pdf", synctex }
  say({
    type: "event",
    id: last("compile").id,
    event: { type: "preview", output } as unknown as CompileEvent,
  })
  await session.pageToSource!({ page: 1, x: 0, y: 0 })
  await session.sourceToPage!({ path: main, line: 1 } as never)
  expect(vi.mocked(readSynctex).mock.calls).toEqual([
    [synctex.data, { root: "/build", files: [main, added] }],
  ])
})

test("fails what waits when the main process does not take the call", async () => {
  vi.spyOn(console, "error").mockReturnValueOnce()
  const driver = connect(() => Promise.reject(new Error("Gone")))
  await expect(driver.probe()).rejects.toMatchObject({
    data: { reason: "crash" },
  })
})

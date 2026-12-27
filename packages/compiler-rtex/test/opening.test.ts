import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import type { ProcessSpec } from "../src/engine.ts"
import { Heart, Watch } from "../src/heartbeat.ts"
import type { HostModule } from "../src/host-module.ts"
import type { PassRequest } from "../src/messages.ts"
import { Processes } from "../src/processes.ts"
import { memoryFile, Scratch } from "../src/scratch.ts"
import { RtexSession, type SessionTools } from "../src/session.ts"
import { Store } from "../src/store.ts"
import { text, write } from "./setup.ts"
import { projectPath } from "@unitex/project-model"

const makeStore = () => new Store(new Scratch(memoryFile(), 2 ** 20).spill)

describe("the engine for typing in a new document", () => {
  let now = 0
  beforeEach(
    () => void vi.spyOn(performance, "now").mockImplementation(() => now)
  )
  afterEach(() => void vi.restoreAllMocks())

  interface Behaviour {
    /** What it takes to read the preamble, and to answer a request, in ms. */
    preamble: number
    answer?: number
    /** Pauses after it has said that it is ready, before it waits. */
    pauses?: boolean
  }

  /** An engine that only takes time. */
  function fakeEngine({ preamble, answer = 0, pauses }: Behaviour) {
    return (options: { beforeStart?(host: HostModule): void }): HostModule => {
      let [left, isReading, waits] = [preamble, true, 0]
      let send = (_: Uint8Array) => {}
      const run = () => {
        for (; left > 0; left -= 5) {
          if (host.tick()) {
            waits = 2
            return 0
          }
          now += 5
        }
        // Otherwise it goes on after its pause.
        if (left === 0) send(new Uint8Array([1, 0, 0, 0, 7]))
        left = -1
        waits = isReading && pauses ? 2 : 1
        if (waits === 1 || !pauses) left = answer
        isReading = false
        return 0
      }
      const host = {
        FS: {
          streams: [],
          ErrnoError: Error,
          chdir() {},
          mkdev() {},
          makedev: (major: number) => major,
          registerDevice(
            device: number,
            { write }: { write?(...args: unknown[]): void }
          ) {
            if (device === 81) {
              send = (data) => write!(null, data, 0, data.length)
            }
          },
        },
        ENV: {},
        HEAPU8: new Uint8Array(0),
        wasmMemory: new WebAssembly.Memory({ initial: 1 }),
        stackSave: () => 0,
        stackRestore() {},
        _sbrk: () => 0,
        callMain: run,
        _host_go_on: run,
        _host_waits: () => waits,
        startAgain() {
          ;[left, isReading] = [preamble, true]
        },
        tick: () => 0,
      } as unknown as HostModule
      options.beforeStart?.(host)
      return host
    }
  }

  function setUp(behaviour: Behaviour, timeoutMs: number) {
    const nothing = () => {}
    const options = {
      create: fakeEngine(behaviour),
      module: {} as WebAssembly.Module,
      store: makeStore(),
      tops: [],
    }
    const passes = {
      start: nothing,
      go: nothing,
      limit: nothing,
      left: () => 1e6,
      kill: nothing,
    }
    const processes = new Processes(
      options as never,
      passes,
      nothing,
      timeoutMs
    )
    const memory = new WebAssembly.Memory({ initial: 1 })
    processes.use(memory)
    const spec: ProcessSpec = {
      program: "lualatex",
      args: ["/w/build/serve/rtex-serve-g0.tex"],
      cwd: "/w",
      env: { RTEX_RESP: "/dev/rtex" },
    }
    const { imports } = processes
    const spawn = () => {
      const data = new TextEncoder().encode(JSON.stringify(spec))
      new Uint8Array(memory.buffer).set(data)
      return imports.host_spawn(0, data.length)
    }
    expect(spawn()).toBe(-1)
    return { processes, imports, spawn }
  }

  test("is a new one if the first took too long", () => {
    // It gets 800 ms, and the next one twice that.
    const { processes, imports, spawn } = setUp({ preamble: 1000 }, 1200)
    while (processes.prepare(10));
    processes.takeLayout()
    expect(imports.host_frame(spawn(), 1e5)).toBe(1)
  })

  test("has the same time in all, whoever waits for it", () => {
    const { processes, imports, spawn } = setUp({ preamble: 1000 }, 1200)
    const start = now
    while (now - start < 500) processes.prepare(10)
    processes.takeLayout()
    expect(imports.host_frame(spawn(), 1e5)).toBe(-2)
    expect(now - start).toBeLessThan(850)
  })

  test("may take longer for a paragraph than for the preamble", () => {
    const { processes, imports, spawn } = setUp(
      { preamble: 100, answer: 3000, pauses: true },
      1200
    )
    const start = now
    while (now - start < 100) processes.prepare(10)
    processes.takeLayout()
    const id = spawn()
    expect(imports.host_frame(id, 1e5)).toBe(1)
    imports.host_write(id, 0, 1)
    expect(imports.host_frame(id, 5000)).toBe(1)
  })
})

test("an edit wakes the run that it waits for", async () => {
  const path = projectPath("main.tex")
  const open = vi.fn()
  const toPasses = vi.fn((_: PassRequest) => {})
  const edited = {
    edit_id: 1,
    source_revision: 2,
    routed: "background",
    reasons: [],
    outcome: { touched: [], added: [], removed: [] },
  }
  const tools = {
    store: makeStore(),
    known: new Map(),
    core: {
      open,
      poll: () => null,
      spans: () => [],
      setDocument: () => edited,
    },
    processes: {
      startAgain() {},
      prepare: () => false,
      stopOutdated: () => false,
    },
    search: () => null,
    toPasses,
    watch: new Watch(60),
    onStuck() {},
    heart: new Heart(() => {}),
    turn: () => new Promise((resolve) => setTimeout(resolve)),
  } as unknown as SessionTools
  const session = new RtexSession(tools, {
    files: new Map([[path, text("One")]]),
    main: path,
    timeoutMs: 60_000,
  })
  const isSuspended = () => {
    const message = toPasses.mock.lastCall?.[0]
    return message?.type === "suspend" && message.isSuspended
  }
  const first = session.compile({ revision: 0 }, () => {})
  await expect.poll(() => open.mock.calls.length).toBe(1)
  expect(session.passStarted(1)).toBe(true)
  session.cancel()
  await first
  await expect.poll(isSuspended, { timeout: 5000 }).toBe(true)
  // It was on its way when the run had to stop.
  session.receive({ type: "opening", id: 1, lists: [], isAll: true })
  session.update(write({ "main.tex": "Two" }))
  void session.compile({ revision: 1 }, () => {})
  await expect.poll(isSuspended, { timeout: 500 }).toBe(false)
  session.cancel()
})

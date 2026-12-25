import { hashContent } from "@unitex/project-model"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { createMemoryCache } from "../src/cache.ts"
import { createFakeDriver, fakePdf, type FakeBuild } from "../src/fake.ts"
import {
  CompilerError,
  type CompileEvent,
  type PageImage,
} from "../src/index.ts"
import type { SchedulerState } from "../src/scheduler.ts"
import { latexProject, options as build, write } from "./samples.ts"
import {
  alter,
  alterEvents,
  crash,
  gate,
  image,
  offer,
  settle,
  start,
} from "./scheduler-harness.ts"

// Neither DOM nor Node types here. Both provide this.
declare function structuredClone(
  value: unknown,
  options: { transfer: ArrayBuffer[] }
): unknown
declare function setTimeout(action: () => void, ms: number): unknown

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 24, 12) }))
afterEach(() => void vi.useRealTimers())

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: unknown) => (error as CompilerError).data.reason
  )

/** Waits in every compile until the test opens the next gate. */
function slowly() {
  const gates: ReturnType<typeof gate>[] = []
  const script = async function* (build: FakeBuild) {
    const next = gate()
    gates.push(next)
    await next.opened
    yield* build.events()
  }
  return { gates, script }
}

describe("compiling", () => {
  test("an incremental engine compiles from the start and on every edit", async () => {
    const run = start()
    expect(run.state.status).toBe("opening")
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    expect(run.state).toMatchObject({
      status: "idle",
      revision: 0,
      result: { revision: 0, ok: true, late: false },
      previewRevision: 0,
      methods: ["sourceToPage", "pageToSource", "commands", "prepare"],
    })
    run.scheduler.edit([write("a")])
    expect(run.state.result?.late).toBe(true)
    await settle()
    expect(run.calls.slice(2)).toEqual(["update 1", "compile 1:1"])
    expect(run.state.result).toEqual({ revision: 1, ok: true, late: false })
    expect(run.previews.map(({ revision }) => revision)).toEqual([0, 1])
  })

  test("another engine compiles after a pause in typing", async () => {
    const run = start({ incremental: false, pauseMs: 500 })
    await settle()
    for (const text of ["a", "ab", "abc"]) {
      run.scheduler.edit([write(text)])
      await vi.advanceTimersByTimeAsync(499)
    }
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    await vi.advanceTimersByTimeAsync(1)
    expect(run.calls.slice(2)).toEqual(["update 1", "compile 1:1"])
    expect(run.state.result).toMatchObject({ revision: 3, late: false })
  })

  test("another engine compiles on demand, and then not again", async () => {
    const run = start({ incremental: false })
    await settle()
    run.scheduler.edit([write("a")])
    run.scheduler.compile()
    await settle()
    expect(run.state.result?.revision).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toHaveLength(4)
  })

  test("in manual mode, nothing compiles by itself", async () => {
    const run = start({ mode: "manual" })
    run.scheduler.edit([write("a")])
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toEqual([])
    run.scheduler.compile()
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    expect(run.state.result).toMatchObject({ revision: 1, late: false })
  })

  test("one compile runs and one waits, which has the last edit", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    for (const text of ["a", "ab", "abc"]) {
      run.scheduler.edit([write(text)])
      await settle()
    }
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    gates[0]!.open()
    await settle()
    // The late preview is shown all the same.
    expect(run.previews).toMatchObject([{ revision: 0, late: true }])
    expect(run.state.result).toEqual({ revision: 0, ok: true, late: true })
    expect(run.calls.slice(2)).toEqual(["update 1", "compile 1:1"])
    gates[1]!.open()
    await settle()
    expect(run.calls).toHaveLength(4)
    expect(run.previews.at(-1)).toMatchObject({ revision: 3, late: false })
    expect(JSON.stringify(run.previews.at(-1))).toContain("abc")
  })

  test("compile does not repeat a running compile of the same text", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    run.scheduler.compile()
    gates[0]!.open()
    await settle()
    expect(run.calls).toHaveLength(2)
    run.scheduler.compile()
    await settle()
    expect(run.calls).toHaveLength(3)
  })

  test("edits while the session opens are not lost", async () => {
    const opening = gate()
    const run = start({ fake: { onOpen: () => opening.opened } })
    await settle()
    run.scheduler.edit([write("one")])
    run.scheduler.edit([write("two")])
    opening.open()
    await settle()
    expect(run.calls).toEqual(["open 1", "update 1", "compile 1:1"])
    expect(JSON.stringify(run.previews)).toContain("two")
    expect(run.state.result).toMatchObject({ revision: 2, late: false })
  })

  test("a session gets each file's last change, in a safe order", async () => {
    const run = start({ mode: "manual" })
    run.scheduler.compile()
    await settle()
    const bytes = new Uint8Array([1])
    const hash = await hashContent(bytes)
    const content = { kind: "binary" as const, hash, bytes }
    run.scheduler.edit([{ type: "write", path: image, content }])
    run.scheduler.edit([write("a")])
    run.scheduler.edit([{ type: "delete", path: image }])
    run.scheduler.edit([])
    run.scheduler.compile()
    await settle()
    expect(run.driver.calls.at(-2)).toEqual({
      call: "update",
      session: 1,
      changes: [write("a"), { type: "delete", path: image }],
    })
    expect(run.state.revision).toBe(3)
  })

  test("shows progress and the log", async () => {
    const { gates, script } = slowly()
    const run = start({
      fake: {
        async *script(build) {
          yield { type: "progress", stage: "queued" }
          yield { type: "log", text: "one " }
          yield { type: "log", text: "two" }
          yield* script(build)
        },
      },
    })
    await settle()
    expect(run.state).toMatchObject({
      status: "compiling",
      stage: "queued",
      log: "one two",
    })
    gates[0]!.open()
    await settle()
    expect(run.state).toMatchObject({ status: "idle", stage: null })
  })
})

describe("pages out of view", () => {
  const pages = "a\n\\newpage\nb\n\\newpage\nc"
  const inView = { viewport: { first: 1, last: 1 } }

  /** Waits before each preview, once `isSlow`. The page in view comes first. */
  async function begin(
    preview: "svg-pages" | "pdf" = "svg-pages",
    incremental = true
  ) {
    const gates: ReturnType<typeof gate>[] = []
    const slow = { is: false }
    const run = start({
      text: "",
      incremental,
      fake: {
        preview,
        async *script(build) {
          for (const event of build.events()) {
            if (slow.is && event.type === "preview") {
              const next = gate()
              gates.push(next)
              await next.opened
            }
            yield event
          }
        },
      },
    })
    run.scheduler.setView(inView)
    await settle()
    slow.is = true
    run.scheduler.edit([write(pages)])
    run.scheduler.compile()
    await settle()
    const next = async () => {
      gates.shift()!.open()
      await settle()
    }
    const calls = () => run.calls.slice(4)
    return { ...run, scheduler: run.scheduler, run, next, calls }
  }

  test("wait for newer text", async () => {
    const { scheduler, run, next, calls } = await begin()
    await next()
    expect(run.previews.at(-1)).toMatchObject({
      revision: 1,
      output: { complete: false },
    })
    expect(calls()).toEqual([])
    scheduler.edit([write(`${pages}c`)])
    scheduler.edit([write(`${pages}cc`)])
    await settle()
    expect(calls()).toEqual(["cancel 1", "update 1", "compile 1:2"])
    expect(run.state.failure).toBeNull()

    // They come in the end.
    run.previews.length = 0
    while (run.state.status !== "idle") {
      // One gate can be left of the compile that was stopped.
      await next()
    }
    expect(run.state.result).toEqual({ revision: 3, ok: true, late: false })
    expect(run.previews.at(-1)).toMatchObject({ output: { complete: true } })
    expect(JSON.stringify(run.previews)).toContain("ccc")
  })

  test("are given up only once those in view are shown", async () => {
    const { scheduler, run, next, calls } = await begin()
    scheduler.edit([write(`${pages}c`)])
    await settle()
    expect(calls()).toEqual([])
    const before = run.previews.length
    await next()
    expect(run.previews).toHaveLength(before + 1)
    expect(calls()).toEqual(["cancel 1", "update 1", "compile 1:2"])
  })

  test("are finished for an export of the same text", async () => {
    const { scheduler, next, calls } = await begin()
    await next()
    const exporting = scheduler.export()
    await settle()
    expect(calls()).toEqual([])
    await next()
    expect(await exporting).toMatchObject({ revision: 1 })
    expect(calls()).toEqual(["export 1"])
  })

  test.each([
    ["an incremental engine", true],
    ["one that waits for a pause in typing", false],
  ])(
    "do not hold up an export of newer text by %s",
    async (_, isIncremental) => {
      const { run, next, calls } = await begin("svg-pages", isIncremental)
      const { scheduler } = run
      await next()
      scheduler.edit([write(`${pages}c`)])
      const exporting = scheduler.export()
      await settle()
      const started = ["cancel 1", "update 1", "compile 1:2"]
      expect(calls()).toEqual(started)
      // Nor does an edit stop the compile that the export needs.
      scheduler.edit([write("newer")])
      while (!calls().includes("export 1")) await next()
      expect(await exporting).toMatchObject({ revision: 2 })
      expect(calls().slice(0, 4)).toEqual([...started, "export 1"])
    }
  )

  test("are not there with a PDF, so nothing is stopped", async () => {
    const { scheduler, next, calls } = await begin("pdf")
    scheduler.edit([write("newer")])
    await next()
    expect(calls()).toEqual(["update 1", "compile 1:2"])
  })

  test("cancel by the user still wins", async () => {
    const { scheduler, run, next, calls } = await begin()
    await next()
    scheduler.edit([write("newer")])
    scheduler.cancel()
    await settle()
    expect(calls()).toEqual(["cancel 1", "cancel 1"])
    expect(run.state.status).toBe("idle")
  })
})

describe("a compile that takes too long", () => {
  /** A text with `endless` never ends. `stops` tells whether the engine can. */
  function begin(text: string, { stops = true, ms = 0 } = {}) {
    const fake = createFakeDriver({
      preview: "pdf",
      async *script(build) {
        const text = JSON.stringify([...build.files.values()])
        yield { type: "progress", stage: "running" }
        if (text.includes("endless")) await new Promise(() => {})
        if (ms) await sleep(ms)
        yield* build.events()
      },
    })
    const driver = alter(fake, (session) => {
      if (stops) return
      const { close } = session
      const cancel = session.cancel.bind(session)
      session.cancel = () => {}
      // As with a worker, only closing it ends the work.
      session.close = () => (cancel(), close.call(session))
    })
    return start({ text, incremental: false, driver })
  }

  test("is stopped by newer text, but not at once", async () => {
    const run = begin("endless")
    await vi.advanceTimersByTimeAsync(5000)
    run.scheduler.edit([write("fixed")])
    await vi.advanceTimersByTimeAsync(14_990)
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    await vi.advanceTimersByTimeAsync(20)
    expect(run.calls.slice(2)).toEqual(["cancel 1", "update 1", "compile 1:1"])
    expect(run.state).toMatchObject({
      status: "idle",
      failure: null,
      result: { revision: 1, ok: true, late: false },
    })
  })

  test("goes on without newer text, however long it takes", async () => {
    const run = begin("endless")
    // A new viewer asks for a compile of the same text.
    run.scheduler.attachViewer(() => {})
    await vi.advanceTimersByTimeAsync(170_000)
    run.scheduler.attachViewer(() => {})
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    run.scheduler.edit([write("fixed")])
    await vi.advanceTimersByTimeAsync(1010)
    expect(run.state.result).toMatchObject({ revision: 1, late: false })
  })

  test("gets a new session if the engine does not stop", async () => {
    const run = begin("endless", { stops: false })
    await settle()
    run.scheduler.edit([write("fixed")])
    await vi.advanceTimersByTimeAsync(22_990)
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    await vi.advanceTimersByTimeAsync(20)
    expect(run.calls).toEqual([
      "open 1",
      "compile 1:0",
      "cancel 1",
      "close 1",
      "open 2",
      "compile 2:0",
    ])
    expect(run.state).toMatchObject({
      status: "idle",
      failure: null,
      result: { revision: 1, late: false },
    })
    expect(run.previews).toHaveLength(1)
  })

  test("ends when the user stops it, until the next edit", async () => {
    const run = begin("endless", { stops: false })
    await settle()
    run.scheduler.cancel()
    await vi.advanceTimersByTimeAsync(3000)
    expect(run.state).toMatchObject({ status: "idle", failure: null })
    expect(run.calls.at(-1)).toBe("close 1")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run.calls.at(-1)).toBe("close 1")
    run.scheduler.edit([write("fixed")])
    await vi.advanceTimersByTimeAsync(1010)
    expect(run.state.result).toMatchObject({ revision: 1, late: false })
  })

  test("is closed in time, however often the user stops it", async () => {
    const run = begin("endless", { stops: false })
    await settle()
    run.scheduler.cancel()
    await vi.advanceTimersByTimeAsync(2000)
    run.scheduler.cancel()
    await vi.advanceTimersByTimeAsync(1000)
    expect(run.calls.at(-1)).toBe("close 1")
    expect(run.state.status).toBe("idle")
  })

  test("leaves no timer behind, even if closing does not end it", async () => {
    const driver = alter(createFakeDriver(), (session) => {
      session.compile = () => ({
        [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
      })
      session.close = async () => {}
    })
    const run = start({ driver })
    await settle()
    const closing = run.scheduler.close()
    await vi.advanceTimersByTimeAsync(5000)
    await closing
    expect(vi.getTimerCount()).toBe(0)
  })

  test("is no failure if the engine crashes when newer text stops it", async () => {
    const driver = alterEvents(
      createFakeDriver({
        async *script(build) {
          const text = JSON.stringify([...build.files.values()])
          if (text.includes("endless")) await new Promise(() => {})
          yield* build.events()
        },
      }),
      async function* (events) {
        for await (const event of events) {
          yield event.type === "cancelled"
            ? { ...event, type: "failed", reason: "crash", detail: "killed" }
            : event
        }
      }
    )
    const run = start({ text: "endless", incremental: false, driver })
    await settle()
    for (const text of ["endless 1", "endless 2", "fixed"]) {
      run.scheduler.edit([write(text)])
      await vi.advanceTimersByTimeAsync(90_000)
      expect(run.state.failure).toBeNull()
    }
    expect(run.state.result).toMatchObject({ revision: 3, late: false })
  })

  test("still ends if someone types all the time", async () => {
    const run = begin("slow", { ms: 50_000 })
    let edits = 0
    const type = async (seconds: number) => {
      for (let i = 0; i < seconds / 2; i++) {
        run.scheduler.edit([write(`slow ${edits++}`)])
        await vi.advanceTimersByTimeAsync(2000)
      }
    }
    const stops = () => run.calls.filter((call) => call === "cancel 1").length
    // The first gets 20 s, the next one 40 s, and then it is enough.
    await type(120)
    expect(run.previews).toHaveLength(1)
    expect(stops()).toBe(2)
    await type(300)
    expect(run.previews.length).toBeGreaterThan(5)
    expect(stops()).toBe(2)
  })

  test("is not stopped while it downloads", async () => {
    const loaded = gate()
    const run = start({
      incremental: false,
      fake: {
        async *script(build) {
          if (build.number === 1) {
            yield { type: "progress", stage: "loading" }
            await loaded.opened
            yield { type: "progress", stage: "running" }
            await new Promise(() => {})
          }
          yield* build.events()
        },
      },
    })
    await settle()
    run.scheduler.edit([write("newer")])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    loaded.open()
    await vi.advanceTimersByTimeAsync(10)
    expect(run.calls.at(-1)).toBe("compile 1:1")
  })
})

describe("the viewer", () => {
  test("viewport and scale go to the next compile", async () => {
    const run = start()
    await settle()
    const view = { viewport: { first: 1, last: 1 }, scale: 2 }
    run.scheduler.setView(view)
    await settle()
    expect(run.calls).toHaveLength(2)
    run.scheduler.edit([write("a\n\\newpage\nb\n\\newpage\nc")])
    await settle()
    expect(run.request).toEqual({ revision: 1, ...view })
    // One compile, two previews.
    expect(run.previews.slice(1)).toMatchObject([
      { revision: 1, output: { complete: false } },
      { revision: 1, output: { complete: true } },
    ])
  })

  test("a full preview is asked for once per viewer and session", async () => {
    const run = start()
    await settle()
    expect(run.request?.fullPreview).toBe(true)
    run.scheduler.edit([write("a")])
    await settle()
    expect(run.request?.fullPreview).toBeUndefined()

    const late: unknown[] = []
    run.scheduler.attachViewer((update) => late.push(update))
    expect(run.state.previewRevision).toBeNull()
    await settle()
    expect(run.request).toEqual({ revision: 1, fullPreview: true })
    expect(late).toMatchObject([{ output: { full: true } }])
    // The first viewer has been replaced, and detaching it changes nothing.
    expect(run.previews).toHaveLength(2)
    run.detach()
    run.scheduler.edit([write("b")])
    await settle()
    expect(late).toHaveLength(2)
  })

  test("a viewer that comes in mid-compile gets no partial preview first", async () => {
    const { gates, script } = slowly()
    const run = start({
      fake: {
        async *script(build) {
          if (build.number === 1) return yield* build.events()
          yield* script(build)
        },
      },
    })
    await settle()
    run.scheduler.edit([write("a")])
    await settle()
    const got: { output: unknown }[] = []
    run.scheduler.attachViewer((update) => got.push(update))
    gates[0]!.open()
    await settle()
    expect(got).toEqual([])
    gates[1]!.open()
    await settle()
    expect(got).toMatchObject([{ revision: 1, output: { full: true } }])
  })

  test("a PDF is shown again to a new viewer without a compile", async () => {
    const run = start({ fake: { preview: "pdf" }, mode: "manual" })
    run.detach()
    run.scheduler.compile()
    await settle()
    run.scheduler.edit([write("a")])
    run.scheduler.attachViewer(run.viewer)
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
    expect(run.previews).toMatchObject([
      { revision: 0, late: true, output: { kind: "pdf" } },
    ])
    expect(run.state.previewRevision).toBe(0)
  })

  test("a viewer may give its PDF away, as pdf.js does", async () => {
    const run = start({ fake: { preview: "pdf" } })
    run.scheduler.attachViewer(({ output }) => {
      if (output.kind !== "pdf") throw new Error("Expected a PDF")
      structuredClone(output.data, { transfer: [output.data.buffer] })
    })
    await settle()

    run.scheduler.attachViewer(run.viewer)
    const { output } = run.previews.at(-1)!
    expect(output.kind === "pdf" && output.data.length).toBeGreaterThan(0)
  })

  test("bitmaps that no viewer gets are closed", async () => {
    const close = vi.fn()
    const driver = createFakeDriver({ preview: "bitmap-pages" })
    const closing = alterEvents(driver, async function* (events) {
      for await (const event of events) {
        if (event.type === "preview" && event.output.kind === "bitmap-pages") {
          for (const { image } of event.output.pages) {
            if (image) image.bitmap.close = close
          }
        }
        yield event
      }
    })
    const run = start({ driver: closing })
    await settle()
    expect(run.previews).toHaveLength(1)
    expect(close).not.toHaveBeenCalled()
    run.detach()
    run.scheduler.edit([write("a\n\\newpage\nb")])
    await settle()
    expect(close).toHaveBeenCalledTimes(2)
  })

  test("an error in the viewer does not stop the work", async () => {
    const errors: unknown[] = []
    const onError = (error: unknown) => void errors.push(error)
    // `process` is not in the types of this package.
    const { process } = globalThis as unknown as {
      process: Record<"on" | "off", (name: string, on: typeof onError) => void>
    }
    process.on("unhandledRejection", onError)
    const run = start()
    run.scheduler.attachViewer(() => {
      throw new Error("viewer bug")
    })
    await settle()
    expect(run.state).toMatchObject({ status: "idle", failure: null })
    vi.useRealTimers()
    await expect.poll(() => errors).toEqual([new Error("viewer bug")])
    process.off("unhandledRejection", onError)
  })
})

describe.each(["live preview", "final build"])("errors in a %s", (slot) => {
  /** The live preview is started by edits, the final build by an export. */
  const isLive = slot === "live preview"
  const other = offer(createFakeDriver({ id: "other" }))

  async function begin(setup: Parameters<typeof start>[0]) {
    const run = start({
      mode: isLive ? "auto" : "manual",
      alternatives: [other],
      ...setup,
    })
    const outcomes: string[] = []
    const go = async (text?: string) => {
      if (text !== undefined) run.scheduler.edit([write(text)])
      if (!isLive) {
        void reasonOf(run.scheduler.export()).then((o) => outcomes.push(o))
      }
      await vi.advanceTimersByTimeAsync(1000)
    }
    await go()
    return { ...run, run, go, outcomes }
  }

  test("document: marks the line and keeps the last good preview", async () => {
    // As Typst does, it has no pages if there is an error.
    const { run, go, outcomes, previews } = await begin({
      fake: {
        *script(build) {
          for (const event of build.events()) {
            const isBroken = JSON.stringify([...build.files]).includes("fake-")
            if (event.type !== "preview" || !isBroken) yield event
          }
        },
      },
    })
    await go("ok\nfake-error: Undefined command")
    expect(run.state).toMatchObject({
      status: "idle",
      failure: null,
      revision: 1,
      previewRevision: 0,
      result: { revision: 1, ok: false, late: false },
      diagnostics: {
        revision: 1,
        items: [{ message: "Undefined command", range: { line: 2 } }],
      },
    })
    expect(previews).toHaveLength(1)
    // The same session goes on.
    await go("ok")
    expect(run.state).toMatchObject({
      previewRevision: 2,
      result: { ok: true },
    })
    expect(run.calls.filter((call) => call.startsWith("open"))).toHaveLength(1)
    if (!isLive) expect(outcomes).toEqual(["resolved", "resolved", "resolved"])
  })

  test.each(["crash", "timeout", "memory"] as const)(
    "engine, %s: restarts with the current files and retries once",
    async (reason) => {
      let edit = () => {}
      const run = start({
        mode: isLive ? "auto" : "manual",
        text: "old",
        fake: {
          *script(build) {
            const { number, revision } = build
            if (number > 1) return yield* build.events()
            // The engine fails while the user types.
            edit()
            yield { type: "failed", revision, reason, detail: "" }
          },
        },
      })
      edit = () => run.scheduler.edit([write("new")])
      if (!isLive) expect((await run.scheduler.export()).revision).toBe(1)
      await settle()
      expect(run.calls.slice(0, 5)).toEqual([
        "open 1",
        "compile 1:0",
        "close 1",
        "open 2",
        "compile 2:0",
      ])
      expect(run.request?.fullPreview).toBe(true)
      expect(run.state).toMatchObject({
        status: "idle",
        failure: null,
        result: { revision: 1, ok: true, late: false },
      })
      expect(run.previews).toMatchObject([
        { revision: 1, output: { full: true } },
      ])
      expect(JSON.stringify(run.previews)).toContain("new")
    }
  )

  test.each(["crash", "timeout", "memory"] as const)(
    "engine, %s again: reports it and offers another engine",
    async (reason) => {
      const { run, go, outcomes } = await begin({ text: `fake-${reason}: x` })
      expect(run.calls).toEqual([
        "open 1",
        "compile 1:0",
        "close 1",
        "open 2",
        "compile 2:0",
        "close 2",
      ])
      expect(run.state).toMatchObject({
        status: "failed",
        failure: { failure: { reason, detail: "x" }, offers: [other] },
        engine: { driver: { id: "fake" } },
      })
      if (!isLive) expect(outcomes).toEqual([reason])

      // The engine changes only now.
      run.scheduler.restart({ engine: other })
      await go()
      expect(run.state).toMatchObject({ engine: other, status: "failed" })
      expect(run.state.failure?.offers[0]?.driver.id).toBe("fake")
    }
  )

  test("setup: says what is missing and does not retry", async () => {
    const { run, outcomes } = await begin({ text: "fake-missing: TeX Live" })
    expect(run.calls).toEqual(["open 1", "compile 1:0", "close 1"])
    expect(run.state).toMatchObject({
      status: "failed",
      failure: {
        failure: {
          reason: "missing",
          missing: [{ kind: "toolchain", name: "TeX Live" }],
        },
        offers: [other],
      },
    })
    if (!isLive) expect(outcomes).toEqual(["missing"])
    // Typing installs nothing. Trying again by hand might help.
    run.scheduler.edit([write("ok")])
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toHaveLength(3)
    run.scheduler.compile()
    await settle()
    expect(run.state).toMatchObject({ status: "idle", failure: null })
  })

  test("setup: a missing package is an error in the document that names it", async () => {
    const missing = { kind: "package" as const, name: "tikz" }
    const { run } = await begin({
      fake: {
        *script({ revision }) {
          yield {
            type: "diagnostics",
            items: [
              {
                severity: "error",
                message: "File `tikz.sty' not found",
                file: null,
                range: null,
                hints: [],
                missing,
              },
            ],
          }
          yield { type: "done", revision, ok: false }
        },
      },
    })
    expect(run.state.failure).toBeNull()
    if (isLive) expect(run.state.diagnostics.items).toMatchObject([{ missing }])
    expect(run.state.result).toMatchObject({ ok: false })
  })

  test("engine: an engine that cannot open is a failure too", async () => {
    const onOpen = () => {
      throw crash()
    }
    const { run, outcomes } = await begin({ fake: { onOpen } })
    expect(run.calls).toEqual(["open 1", "open 2"])
    expect(run.state).toMatchObject({
      status: "failed",
      failure: { failure: { reason: "crash", detail: "boom" } },
    })
    if (!isLive) expect(outcomes).toEqual(["crash"])
  })

  test("setup: an engine that cannot open for want of something", async () => {
    const missing = [{ kind: "toolchain" as const, name: "typst" }]
    const onOpen = () => {
      throw new CompilerError({ reason: "missing", detail: "", missing })
    }
    const { run } = await begin({ fake: { onOpen } })
    expect(run.calls).toEqual(["open 1"])
    expect(run.state.failure?.failure).toMatchObject({ missing })
  })
})

describe("the retry", () => {
  test("a viewer that comes while it recovers gets every page", async () => {
    const more = gate()
    const run = start({
      incremental: false,
      fake: {
        async *script(build) {
          if (build.number <= 2) throw crash()
          for await (const event of build.events()) {
            yield event
            if (event.type === "preview") await more.opened
          }
        },
      },
    })
    await settle()
    expect(run.state.status).toBe("failed")
    run.scheduler.edit([write("a")])
    await vi.advanceTimersByTimeAsync(1010)
    expect(run.state).toMatchObject({ status: "compiling", previewRevision: 1 })
    run.scheduler.attachViewer(run.viewer)
    more.open()
    await settle()
    expect(run.state).toMatchObject({ status: "idle", previewRevision: 1 })
  })

  test("is not given again while the document keeps crashing", async () => {
    const run = start({ text: "fake-crash: x" })
    await settle()
    const opens = () => run.calls.filter((c) => c.startsWith("open")).length
    expect(opens()).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(opens()).toBe(2)

    // An edit may be the cure. It gets one attempt, after a pause.
    run.scheduler.edit([write("a fake-crash: x")])
    run.scheduler.edit([write("ab fake-crash: x")])
    await settle()
    expect(opens()).toBe(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(opens()).toBe(3)
    expect(run.state.status).toBe("failed")

    run.scheduler.edit([write("cured")])
    await vi.advanceTimersByTimeAsync(1000)
    expect(run.state).toMatchObject({
      status: "idle",
      failure: null,
      result: { revision: 3, ok: true, late: false },
    })
    // Newer text than that of the retry was built, so there is a new one.
    run.scheduler.edit([write("fake-crash: x")])
    await settle()
    expect(opens()).toBe(4 + 1)
    expect(run.state.status).toBe("failed")
  })

  test("is given again when the user asks", async () => {
    const run = start({ text: "fake-crash: x" })
    await settle()
    const opens = () => run.calls.filter((c) => c.startsWith("open")).length
    run.scheduler.compile()
    expect(run.state.failure).toBeNull()
    await settle()
    expect(opens()).toBe(4)
    await expect(run.scheduler.export()).rejects.toThrow("crash")
    expect(opens()).toBe(6)
    run.scheduler.restart()
    await settle()
    expect(opens()).toBe(8)
  })

  test("is not given again if only the export crashes", async () => {
    const driver = alter(createFakeDriver(), (session) => {
      session.export = async () => {
        throw crash()
      }
    })
    const run = start({ driver, mode: "manual" })
    await expect(run.scheduler.export()).rejects.toThrow("boom")
    // Each compile finished, but it was of the same text.
    expect(run.calls).toEqual([
      "open 1",
      "compile 1:0",
      "close 1",
      "open 2",
      "compile 2:0",
      "close 2",
    ])
    expect(run.state.status).toBe("failed")
  })

  test("a session that breaks between compiles is replaced", async () => {
    let crashes = 1
    const driver = alter(createFakeDriver(), (session) => {
      const commands = session.commands!.bind(session)
      session.commands = async () => {
        if (crashes-- > 0) throw crash()
        return commands()
      }
    })
    const run = start({ driver })
    await settle()
    expect(await run.scheduler.commands()).toEqual([])
    await settle()
    expect(run.calls.slice(2)).toEqual(["close 1", "open 2", "compile 2:0"])
    expect(run.request?.fullPreview).toBe(true)
    expect(await run.scheduler.commands()).toHaveLength(1)
  })
})

describe("a driver that breaks the rules has crashed", () => {
  const broken = (change: (events: CompileEvent[]) => Iterable<CompileEvent>) =>
    alterEvents(createFakeDriver(), async function* (events) {
      const all: CompileEvent[] = []
      for await (const event of events) all.push(event)
      yield* change(all)
    })

  const cases = {
    "throws in compile": alter(createFakeDriver(), (session) => {
      session.compile = () => {
        throw new TypeError("oops")
      }
    }),
    "throws between events": broken(function* (events) {
      yield events[0]!
      throw new TypeError("oops")
    }),
    "ends without a last event": broken((events) => events.slice(0, -1)),
    "sends events after the last one": broken((events) => [
      ...events,
      ...events,
    ]),
    "sends the revision of another compile": broken((events) =>
      events.map((event) =>
        event.type === "done" ? { ...event, revision: 7 } : event
      )
    ),
    "cancels by itself": broken(() => [{ type: "cancelled", revision: 0 }]),
  }

  test.each(Object.entries(cases))("%s", async (_, driver) => {
    const run = start({ driver })
    await settle()
    const opens = run.calls.filter((call) => call.startsWith("open"))
    const closes = run.calls.filter((call) => call.startsWith("close"))
    expect([opens.length, closes.length]).toEqual([2, 2])
    expect(run.state).toMatchObject({
      status: "failed",
      failure: { failure: { reason: "crash" } },
    })
  })

  test("throws in update", async () => {
    const driver = alter(createFakeDriver(), (session) => {
      session.update = () => {
        throw new TypeError("oops")
      }
    })
    const run = start({ driver })
    await settle()
    run.scheduler.edit([write("a")])
    await settle()
    // The new session starts with the edit, so it needs no update.
    expect(run.state).toMatchObject({
      status: "idle",
      result: { revision: 1, late: false },
    })
  })

  test.each(["opens", "compiles"])(
    "the engine is gone before anything else goes on, if it %s",
    async (moment) => {
      const wait = gate()
      const opening = gate()
      const driver = alter(
        createFakeDriver({
          onOpen: () => (moment === "opens" ? opening.opened : undefined),
        }),
        (session) => {
          const close = session.close.bind(session)
          session.close = () => wait.opened.then(close)
        }
      )
      const run = start({ driver })
      await settle()
      if (moment === "compiles") {
        run.scheduler.restart()
        await settle()
        expect(run.calls).not.toContain("open 2")
      }

      let isClosed = false
      void run.scheduler.close().then(() => (isClosed = true))
      opening.open()
      await settle()
      expect(isClosed).toBe(false)
      wait.open()
      await settle()
      expect(isClosed).toBe(true)
      expect(run.calls.at(-1)).toBe("close 1")
    }
  )

  test("a close that rejects or hangs does not hold up the next session", async () => {
    const driver = alter(createFakeDriver(), (session) => {
      session.close = () => new Promise(() => {})
    })
    const run = start({ driver })
    await settle()
    run.scheduler.restart()
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls.at(-1)).toBe("compile 2:0")
    const closing = run.scheduler.close()
    await vi.advanceTimersByTimeAsync(5000)
    await closing
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("export", () => {
  const exported = (run: ReturnType<typeof start>) =>
    run.calls.filter((call) => /^(compile|export)/.test(call))

  test("compiles first if the text is newer than the last compile", async () => {
    const run = start({ incremental: false })
    await settle()
    expect((await run.scheduler.export()).revision).toBe(0)
    expect(exported(run)).toEqual(["compile 1:0", "export 1"])
    run.scheduler.edit([write("a\n\\newpage\nb % fake-warning: hm")])
    const result = await run.scheduler.export()
    expect(result).toMatchObject({
      revision: 1,
      diagnostics: [{ message: "hm" }],
    })
    expect(exported(run).slice(2)).toEqual(["compile 1:1", "export 1"])
    // The export did what the pause in typing was waiting for.
    await vi.advanceTimersByTimeAsync(5000)
    expect(exported(run)).toHaveLength(4)
  })

  test("works while the session opens and after it failed", async () => {
    const run = start({ text: "fake-crash: x" })
    await expect(run.scheduler.export()).rejects.toThrow("crash")
    run.scheduler.edit([write("ok")])
    expect((await run.scheduler.export()).revision).toBe(1)
    await settle()
    expect(run.state.status).toBe("idle")
  })

  test("waits for a running compile, and edits wait for the export", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    run.scheduler.edit([write("one")])
    const exporting = run.scheduler.export()
    gates[0]!.open()
    await settle()
    expect(run.calls.at(-1)).toBe("compile 1:1")
    run.scheduler.edit([write("two")])
    gates[1]!.open()
    // Not late: the session has not seen "two".
    expect(await exporting).toMatchObject({ revision: 1 })
    await settle()
    expect(exported(run)).toEqual([
      "compile 1:0",
      "compile 1:1",
      "export 1",
      "compile 1:2",
    ])
    gates[2]!.open()
    await settle()
    expect(run.state.result).toEqual({ revision: 2, ok: true, late: false })
  })

  test("two at once share the work, a later one gets the newer text", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script }, mode: "manual" })
    const first = [run.scheduler.export(), run.scheduler.export()]
    await settle()
    run.scheduler.edit([write("new")])
    const second = run.scheduler.export()
    gates[0]!.open()
    const results = await Promise.all(first)
    expect(results.map(({ revision }) => revision)).toEqual([0, 0])
    await settle()
    gates[1]!.open()
    expect((await second).revision).toBe(1)
    expect(exported(run)).toEqual([
      "compile 1:0",
      "export 1",
      "compile 1:1",
      "export 1",
    ])
  })

  test("a crash during an export makes it of the current text", async () => {
    let exports = 0
    const during = gate()
    const driver = alter(createFakeDriver(), (session) => {
      const next = session.export.bind(session)
      session.export = async (format) => {
        if (++exports > 1) return next(format)
        await during.opened
        throw crash()
      }
    })
    const run = start({ driver, mode: "manual" })
    const exporting = run.scheduler.export()
    await settle()
    run.scheduler.edit([write("new")])
    during.open()
    expect((await exporting).revision).toBe(1)
  })

  test("does not reuse a compile from before midnight", async () => {
    const run = start({ mode: "manual" })
    await run.scheduler.export()
    await run.scheduler.export()
    expect(exported(run)).toEqual(["compile 1:0", "export 1", "export 1"])
    vi.setSystemTime(new Date(2026, 11, 25, 0, 1))
    await run.scheduler.export()
    expect(exported(run).slice(3)).toEqual(["compile 1:0", "export 1"])
  })
})

describe("finished builds", () => {
  test("are reused, by another session too, until something changes", async () => {
    const cache = createMemoryCache()
    const first = start({ mode: "manual", cache })
    const { data } = await first.scheduler.export()
    const run = start({ mode: "manual", cache })
    expect(await run.scheduler.export()).toEqual({
      revision: 0,
      data,
      diagnostics: [],
    })
    expect(run.calls).toEqual(["open 1"])
    run.scheduler.edit([write("new")])
    await run.scheduler.export()
    expect(run.calls.at(-1)).toBe("export 1")
  })

  test("are not reused for another toolchain of the same version", async () => {
    const cache = createMemoryCache()
    const builds: boolean[] = []
    for (const fingerprint of ["a", "b", "b"]) {
      const run = start({ mode: "manual", cache })
      const { engine } = run.state
      const info = { ...engine.info, fingerprint }
      run.scheduler.restart({ engine: { ...engine, info } })
      await run.scheduler.export()
      builds.push(run.calls.includes("export 1"))
    }
    expect(builds).toEqual([true, true, false])
  })

  test("are ignored by a rebuild and by a clean build", async () => {
    const cache = createMemoryCache()
    const run = start({ mode: "manual", cache })
    await run.scheduler.export()
    await run.scheduler.export({ rebuild: true })
    expect(run.calls.slice(3)).toEqual(["compile 1:0", "export 1"])
    run.scheduler.restart({ build: { ...build, clean: true } })
    await run.scheduler.export()
    expect(run.calls.at(-1)).toBe("export 2")
  })

  const stored = async (
    setup: Parameters<typeof start>[0],
    act?: (run: ReturnType<typeof start>) => void
  ) => {
    const cache = createMemoryCache()
    const set = vi.spyOn(cache, "set")
    const run = start({ mode: "manual", cache, ...setup })
    const exporting = reasonOf(run.scheduler.export())
    act?.(run)
    await exporting
    return set.mock.calls.length
  }

  test("are stored only if complete, without errors and of one day", async () => {
    expect(await stored({})).toBe(1)
    expect(await stored({ text: "fake-error: x" })).toBe(0)
    expect(await stored({ text: "fake-crash: x" })).toBe(0)
    expect(await stored({}, (run) => run.scheduler.cancel())).toBe(0)
    // The server has a cache of its own.
    expect(await stored({ place: "server" })).toBe(0)
    const midnight = createFakeDriver({
      *script(build) {
        vi.setSystemTime(new Date(2026, 11, 25))
        yield* build.events()
      },
    })
    expect(await stored({ driver: midnight })).toBe(0)
  })

  test("an edit during the lookup waits for the export", async () => {
    const memory = createMemoryCache()
    let edit = () => {}
    const cache = {
      ...memory,
      get: async () => {
        edit()
        return null
      },
    }
    const run = start({ cache, text: "old" })
    edit = () => run.scheduler.edit([write("new\n\\newpage\npage")])
    const exporting = run.scheduler.export()
    expect(await exporting).toEqual({
      revision: 0,
      data: fakePdf(1),
      diagnostics: [],
    })
    await settle()
    expect(run.state.result).toEqual({ revision: 1, ok: true, late: false })
  })

  test("a cache that fails is no reason to fail", async () => {
    const cache = {
      get: () => Promise.reject(new Error("disk")),
      set: () => Promise.reject(new Error("disk")),
    }
    const run = start({ mode: "manual", cache })
    expect((await run.scheduler.export()).data).not.toBeNull()
  })
})

describe("cancel", () => {
  test("stops the running and the waiting compile until the next edit", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    run.scheduler.edit([write("a")])
    run.scheduler.cancel()
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0", "cancel 1"])
    expect(run.state).toMatchObject({ status: "idle", failure: null })
    run.scheduler.edit([write("b")])
    await settle()
    gates[1]!.open()
    await settle()
    expect(run.state.result).toMatchObject({ revision: 2, late: false })
  })

  test("work asked for right after it still happens", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    run.scheduler.cancel()
    run.scheduler.compile()
    await settle()
    expect(gates).toHaveLength(2)
    run.scheduler.cancel()
    const exporting = run.scheduler.export()
    await settle()
    gates[2]!.open()
    expect((await exporting).revision).toBe(0)
  })

  test("while the session opens, it closes that session", async () => {
    const opening = gate()
    const run = start({ fake: { onOpen: () => opening.opened } })
    await settle()
    run.scheduler.cancel()
    expect(run.state.status).toBe("idle")
    opening.open()
    await settle()
    expect(run.calls).toEqual(["open 1", "close 1"])
  })

  test("by a listener just after the session opened, it leaves later work alone", async () => {
    const run = start({
      fake: {
        async *script(build) {
          await sleep(5000)
          yield* build.events()
        },
      },
    })
    const stopOnce = run.scheduler.subscribe(() => {
      if (run.state.methods.length === 0) return
      stopOnce()
      run.scheduler.cancel()
    })
    await settle()
    expect(run.state.status).toBe("idle")
    run.scheduler.edit([write("a")])
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toEqual(["open 1", "cancel 1", "update 1", "compile 1:1"])
    expect(run.state.result).toMatchObject({ revision: 1, late: false })
  })

  test("rejects an export, and the session stays", async () => {
    const run = start({ mode: "manual" })
    run.scheduler.compile()
    await settle()
    const exporting = reasonOf(run.scheduler.export())
    run.scheduler.cancel()
    expect(await exporting).toBe("cancelled")
    await settle()
    expect((await run.scheduler.export()).revision).toBe(0)
    expect(run.calls.filter((call) => call.startsWith("open"))).toHaveLength(1)
  })

  test("a crash after it is not reported or retried", async () => {
    const { gates, script } = slowly()
    const driver = alterEvents(
      createFakeDriver({ script }),
      async function* (events) {
        for await (const event of events) {
          yield event.type === "cancelled"
            ? { ...event, type: "failed", reason: "crash", detail: "killed" }
            : event
        }
      }
    )
    const run = start({ driver })
    await settle()
    run.scheduler.cancel()
    await settle()
    expect(run.calls.slice(2)).toEqual(["cancel 1", "close 1"])
    expect(run.state).toMatchObject({ status: "idle", failure: null })
    expect(gates).toHaveLength(1)
  })

  test("with nothing running it only stops the pause", async () => {
    const run = start({ incremental: false })
    await settle()
    run.scheduler.edit([write("a")])
    run.scheduler.cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toEqual(["open 1", "compile 1:0"])
  })
})

describe("restart", () => {
  test("switches the engine in mid-compile", async () => {
    const { gates, script } = slowly()
    const run = start({ fake: { script } })
    await settle()
    run.scheduler.edit([write("a")])
    const exporting = reasonOf(run.scheduler.export())
    const other = createFakeDriver({ id: "other" })
    run.scheduler.restart({ engine: offer(other) })
    expect(run.state.engine.driver.id).toBe("other")
    expect(await exporting).toBe("cancelled")
    gates[0]!.open()
    await settle()
    expect(run.calls).toEqual(["open 1", "compile 1:0", "close 1"])
    // Only the new engine's preview, which is full and has the last edit.
    expect(run.previews).toMatchObject([
      { revision: 1, output: { full: true } },
    ])
    expect(other.calls).toMatchObject([
      { call: "open" },
      { call: "compile", request: { revision: 0, fullPreview: true } },
    ])
  })

  test("while the session opens, it closes that session", async () => {
    const opening = gate()
    const run = start({ fake: { onOpen: () => opening.opened } })
    await settle()
    const other = createFakeDriver()
    run.scheduler.restart({ engine: offer(other) })
    await settle()
    expect(run.state.result?.revision).toBe(0)
    opening.open()
    await settle()
    expect(run.calls).toEqual(["open 1", "close 1"])
    expect(run.previews).toHaveLength(1)
  })

  test("takes a new requirement and new options", async () => {
    const seen: FakeBuild[] = []
    const run = start({
      fake: {
        script(build) {
          seen.push(build)
          return build.events()
        },
      },
    })
    await settle()
    const project = latexProject("other")
    const requirement = {
      language: "latex" as const,
      engine: "xelatex" as const,
      texlive: "2026",
      main: project.requirement.main,
    }
    run.scheduler.restart({
      project: { ...project, requirement },
      build: { ...build, shellEscape: true },
    })
    await settle()
    expect(seen.at(-1)?.requirement).toEqual(requirement)
    expect(run.driver.calls).toContainEqual({
      call: "open",
      session: 2,
      options: { ...build, shellEscape: true },
    })
    expect(run.state).toMatchObject({ revision: 1, result: { late: false } })
  })
})

describe("close", () => {
  test.each(["opening", "compiling", "exporting", "pausing"])(
    "while %s: nothing is reported and nothing is left",
    async (moment) => {
      const wait = gate()
      const run = start({
        incremental: moment !== "pausing",
        fake: {
          onOpen: () => (moment === "opening" ? wait.opened : undefined),
          async *script(build) {
            if (moment === "compiling") await wait.opened
            yield* build.events()
          },
        },
      })
      const listener = vi.fn()
      run.scheduler.subscribe(listener)
      await settle()
      if (moment === "pausing") run.scheduler.edit([write("a")])
      const exporting =
        moment === "exporting" ? reasonOf(run.scheduler.export()) : null
      expect(run.state.status).toBe(moment === "pausing" ? "idle" : moment)

      const previews = run.previews.length
      listener.mockClear()
      const closing = run.scheduler.close()
      expect(run.scheduler.close()).toBe(closing)
      wait.open()
      await vi.advanceTimersByTimeAsync(0)
      await closing
      await vi.advanceTimersByTimeAsync(60_000)
      if (exporting) expect(await exporting).toBe("cancelled")
      expect(listener).not.toHaveBeenCalled()
      expect(run.previews).toHaveLength(previews)
      expect(run.calls.at(-1)).toBe("close 1")
      expect(run.state.status).toBe("closed")
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  test("afterwards nothing has an effect", async () => {
    const run = start()
    await settle()
    await run.scheduler.close()
    const calls = run.calls.length
    const { scheduler } = run
    scheduler.edit([write("a")])
    scheduler.compile()
    scheduler.cancel()
    scheduler.restart()
    scheduler.attachViewer(run.viewer)()
    expect(await scheduler.commands()).toEqual([])
    expect(await reasonOf(scheduler.export())).toBe("cancelled")
    await vi.advanceTimersByTimeAsync(5000)
    expect(run.calls).toHaveLength(calls)
    expect(run.state.revision).toBe(0)
  })

  test("by a listener or the viewer, at any event", async () => {
    // Counts the calls of the caller, and closes at each of them in turn.
    for (let at = 1; ; at++) {
      let count = 0
      const run = start()
      const called = () => {
        expect(run.state.status).not.toBe("closed")
        if (++count === at) void run.scheduler.close()
      }
      run.scheduler.subscribe(called)
      run.scheduler.attachViewer(called)
      await settle()
      if (count < at) break
      expect(count).toBe(at)
      const opens = run.calls.filter((call) => call.startsWith("open"))
      const closes = run.calls.filter((call) => call.startsWith("close"))
      expect(closes).toHaveLength(opens.length)
      expect(at).toBeLessThan(50)
    }
  })
})

describe("the state", () => {
  test("is the same object until it changes, as React needs", async () => {
    const run = start()
    await settle()
    const seen: SchedulerState[] = []
    const stop = run.scheduler.subscribe(() => seen.push(run.state))
    const before = run.state
    expect(run.state).toBe(before)
    run.scheduler.setView({ scale: 2 })
    expect(run.state).toBe(before)
    run.scheduler.edit([write("a")])
    expect(run.state).not.toBe(before)
    expect(before.revision).toBe(0)
    await settle()
    expect(seen.at(-1)).toBe(run.state)
    stop()
    const count = seen.length
    run.scheduler.edit([write("b")])
    await settle()
    expect(seen).toHaveLength(count)
  })
})

describe("questions to the session", () => {
  test("are answered by it, or empty", async () => {
    const at = latexProject().requirement.main
    const run = start({ fake: { preview: "bitmap-pages" } })
    const { scheduler } = run
    expect(await scheduler.sourceToPage({ path: at, line: 2 })).toEqual([])
    await settle()
    const [box] = await scheduler.sourceToPage({ path: at, line: 2 })
    expect(box?.page).toBe(0)
    expect(await scheduler.pageToSource(box!)).toMatchObject({ line: 2 })
    expect(await scheduler.drawPages([1], 2)).toMatchObject([{ page: 1 }])

    await scheduler.prepare({ path: at, line: 2 })
    expect(run.driver.calls.at(-1)).toMatchObject({
      call: "prepare",
      location: { path: at, line: 2 },
    })
    expect(run.state.status).toBe("idle")

    const without = start({
      fake: { without: ["pageToSource", "commands", "prepare"] },
    })
    await settle()
    expect(without.state.methods).toEqual(["sourceToPage"])
    await without.scheduler.prepare({ path: at, line: 2 })
    expect(await without.scheduler.pageToSource(box!)).toBeNull()
    expect(await without.scheduler.commands()).toEqual([])
  })

  test("an answer from a session that is gone does not count", async () => {
    const answer = gate()
    const close = vi.fn()
    const bitmap = { width: 1, height: 1, close }
    const images: PageImage[] = [{ page: 0, version: 1, scale: 1, bitmap }]
    const driver = alter(
      createFakeDriver({ preview: "bitmap-pages" }),
      (session) => {
        session.drawPages = async () => {
          await answer.opened
          return images
        }
      }
    )
    const run = start({ driver })
    await settle()
    const drawing = run.scheduler.drawPages([0], 1)
    run.scheduler.restart()
    answer.open()
    expect(await drawing).toEqual([])
    expect(close).toHaveBeenCalledOnce()
  })
})

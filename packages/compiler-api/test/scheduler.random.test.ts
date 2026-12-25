import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { createFakeDriver, fakePdf } from "../src/fake.ts"
import { CompilerError, type Preview, type Session } from "../src/index.ts"
import { createScheduler, type PreviewUpdate } from "../src/scheduler.ts"
import { latexProject, main, options as build, write } from "./samples.ts"
import { crash, offer } from "./scheduler-harness.ts"

/** To look at one failure, put only its seed here. */
const seeds = Array.from({ length: 400 }, (_, i) => i + 1)

/** The generator mulberry32: small, and the same everywhere. */
function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  return {
    chance: (probability: number) => next() < probability,
    below: (limit: number) => Math.floor(next() * limit),
  }
}
type Random = ReturnType<typeof randomFrom>

declare function setTimeout(action: () => void, ms: number): unknown
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

function randomText(random: Random): string {
  const lines = Array.from({ length: 1 + random.below(6) }, () =>
    random.chance(0.4) ? "\\newpage" : `text ${random.below(4)}`
  )
  if (random.chance(0.1)) lines.push("fake-error: x")
  if (random.chance(0.08)) lines.push("fake-crash: x")
  if (random.chance(0.02)) lines.push("fake-missing: x")
  return lines.join("\n")
}

const pagesIn = (text: string) => text.split("\\newpage").length

/** Takes its time, crashes now and then, and writes down what happens to it. */
function watchedDriver(id: string, random: Random) {
  const sent = new Map<Preview, { session: number; index: number }>()
  const open = new Set<number>()
  const mistakes: string[] = []
  let sessions = 0

  const fake = createFakeDriver({
    id,
    async onOpen() {
      await sleep(random.below(40))
      if (random.chance(0.05)) throw crash("open")
    },
    async *script(build) {
      for (const event of build.events()) {
        if (random.chance(0.5)) await sleep(random.below(30))
        if (random.chance(0.02)) {
          const { revision } = build
          yield { type: "failed", revision, reason: "timeout", detail: "" }
          return
        }
        yield event
      }
    },
  })

  const driver = {
    ...fake,
    async open(...args: Parameters<typeof fake.open>): Promise<Session> {
      const session = await fake.open(...args)
      const number = ++sessions
      let previews = 0
      let running = 0
      open.add(number)
      const { compile, export: exportPdf, close } = session

      const begin = () => {
        if (++running > 1) mistakes.push("two at once in a session")
        if (!open.has(number)) mistakes.push("used after close")
      }
      session.compile = async function* (request) {
        begin()
        for await (const event of compile.call(session, request)) {
          if (event.type === "preview") {
            sent.set(event.output, { session: number, index: previews++ })
          }
          if (/^(done|failed|cancelled)$/.test(event.type)) running--
          yield event
        }
      }
      session.export = async (format) => {
        begin()
        try {
          await sleep(random.below(30))
          if (random.chance(0.05)) throw crash("export")
          return await exportPdf.call(session, format)
        } finally {
          running--
        }
      }
      session.close = async () => {
        if (!open.delete(number)) mistakes.push("closed twice")
        await sleep(random.below(20))
        return close.call(session)
      }
      return session
    },
  }
  return { driver, calls: fake.calls, sent, open, mistakes }
}

async function play(seed: number) {
  const random = randomFrom(seed)
  const engines = ["a", "b"].map((id) => watchedDriver(id, random))
  const offers = engines.map(({ driver }) =>
    offer(driver, random.chance(0.5), "browser", Infinity)
  )
  const mode = random.chance(0.8) ? "auto" : "manual"

  /** The text at each revision. */
  const texts = [randomText(random)]
  const text = () => texts.at(-1)!
  const scheduler = createScheduler({
    engine: offers[0]!,
    alternatives: [offers[1]!],
    project: latexProject(text()),
    build,
    mode,
    pauseMs: 50,
    patienceMs: 10 + random.below(100),
  })
  let isClosed = false
  const check = () => {
    expect(isClosed, "nothing is reported after close").toBe(false)
    expect(scheduler.getState().revision).toBe(texts.length - 1)
  }
  scheduler.subscribe(check)

  /** What the present viewer got. Checks each preview against the last. */
  let shown: PreviewUpdate[] = []
  let detach = () => {}
  const attach = () => {
    const got: PreviewUpdate[] = (shown = [])
    detach = scheduler.attachViewer((update) => {
      check()
      expect(got, "the viewer was detached").toBe(shown)
      const last = got.at(-1)
      const { output } = update
      const find = (output: Preview) => {
        const engine = engines.findIndex(({ sent }) => sent.has(output))
        return { engine, ...engines[engine]!.sent.get(output)! }
      }
      const { engine, session, index } = find(output)
      const before = last && find(last.output)
      if (before?.engine === engine && before.session === session) {
        expect(index, "no preview is left out").toBe(before.index + 1)
      } else {
        expect(output, "starts full").toMatchObject({ full: true })
      }
      if (last) expect(update.revision).toBeGreaterThanOrEqual(last.revision)
      got.push(update)
    })
  }
  attach()

  const exports: Promise<void>[] = []
  /** Whether the last edit may stay as it is, because the user cancelled. */
  let isLeft = mode === "manual"

  const actions: [number, () => void][] = [
    [
      12,
      () => {
        texts.push(randomText(random))
        scheduler.edit([write(text())])
        isLeft = mode === "manual"
      },
    ],
    [
      2,
      () => {
        scheduler.compile()
        isLeft = false
      },
    ],
    [
      2,
      () => {
        scheduler.cancel()
        isLeft = true
      },
    ],
    [
      2,
      () => {
        const asked = texts.length - 1
        exports.push(
          scheduler.export().then(
            ({ revision, data }) => {
              expect(revision).toBeGreaterThanOrEqual(asked)
              expect(data).toEqual(fakePdf(pagesIn(texts[revision]!)))
            },
            (error: unknown) => expect(error).toBeInstanceOf(CompilerError)
          )
        )
      },
    ],
    [
      1,
      () => {
        scheduler.restart({ engine: offers[random.below(2)]! })
        isLeft = mode === "manual"
      },
    ],
    [1, attach],
    [1, () => (detach(), (shown = []))],
    [1, () => scheduler.setView({ viewport: { first: 1, last: 1 } })],
    [1, () => void scheduler.prepare({ path: main, line: 1 })],
  ]
  const total = actions.reduce((sum, [weight]) => sum + weight, 0)
  const steps = 10 + random.below(40)
  for (let i = 0; i < steps; i++) {
    let pick = random.below(total)
    actions.find(([weight]) => (pick -= weight) < 0)![1]()
    if (random.chance(0.7)) {
      await vi.advanceTimersByTimeAsync(random.below(80))
    }
  }

  const count = () => engines.reduce((sum, { calls }) => sum + calls.length, 0)
  if (random.chance(0.7)) {
    // Everything comes to rest, with the last edit built or a failure shown.
    if (shown.length === 0) attach()
    await vi.advanceTimersByTimeAsync(5000)
    const calls = count()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(count(), "it stops by itself").toBe(calls)
    const state = scheduler.getState()
    expect(state.status).toBe(state.failure ? "failed" : "idle")
    await Promise.all(exports)
    if (!state.failure && !isLeft) {
      expect(state.result).toMatchObject({
        revision: texts.length - 1,
        late: false,
      })
      if (mode === "auto") {
        expect(pagesOf(shown), "the viewer shows it").toEqual(
          await pagesFor(text())
        )
        expect(state.previewRevision).toBe(texts.length - 1)
      }
    }
  }

  const closing = scheduler.close()
  isClosed = true
  await vi.advanceTimersByTimeAsync(10_000)
  await closing
  await Promise.all(exports)
  const calls = count()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(count(), "nothing runs after close").toBe(calls)
  for (const { open, mistakes } of engines) {
    expect(mistakes).toEqual([])
    expect([...open], "every session is closed").toEqual([])
  }
}

/** Applies previews as a viewer does. */
function pagesOf(updates: PreviewUpdate[]): string[] {
  let pages: string[] = []
  for (const { output } of updates) {
    if (output.kind !== "svg-pages") throw new Error("Expected SVG")
    if (output.full) pages = []
    for (const { page, svg } of output.pages) pages[page] = svg
    if (output.complete) pages.length = output.pageCount
  }
  return pages
}

async function pagesFor(text: string): Promise<string[]> {
  const session = await createFakeDriver().open(latexProject(text), build)
  const updates: PreviewUpdate[] = []
  for await (const event of session.compile({ revision: 0 })) {
    if (event.type !== "preview") continue
    updates.push({ revision: 0, late: false, output: event.output })
  }
  return pagesOf(updates)
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test("keeps its promises whatever happens", { timeout: 60_000 }, async () => {
  const errors: unknown[] = []
  const onError = (error: unknown) => void errors.push(error)
  // Errors in a listener or viewer arrive here. This package has no Node types.
  const { process } = globalThis as unknown as {
    process: Record<"on" | "off", (name: string, on: typeof onError) => void>
  }
  process.on("unhandledRejection", onError)
  try {
    for (const seed of seeds) {
      try {
        await play(seed)
        if (errors.length > 0) throw errors[0]
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Seed ${seed}: ${message}`, { cause: error })
      }
    }
  } finally {
    process.off("unhandledRejection", onError)
  }
})

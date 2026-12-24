import { projectPath } from "@unitex/project-model"
import { vi } from "vitest"

import type { EngineOffer, EnginePlace } from "../src/choose-engine.ts"
import {
  createFakeDriver,
  type FakeDriver,
  type FakeDriverOptions,
} from "../src/fake.ts"
import {
  CompilerError,
  type CompileEvent,
  type CompilerDriver,
  type Session,
} from "../src/index.ts"
import {
  createScheduler,
  type PreviewUpdate,
  type SchedulerOptions,
} from "../src/scheduler.ts"
import { latexProject, options as build } from "./samples.ts"

/** A promise that the test settles. */
export function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { open, opened }
}

/** Lets everything happen that needs no time. */
export const settle = () => vi.advanceTimersByTimeAsync(0)

/**
 * The engine opens at most `maxOpens` times and hangs after that. Otherwise a
 * scheduler that retries without end would hang the test instead of failing it.
 */
export function offer(
  driver: CompilerDriver,
  incremental = true,
  place: EnginePlace = "browser",
  maxOpens = 20
): EngineOffer {
  let opens = 0
  const limited: CompilerDriver = {
    ...driver,
    open: (project, options) =>
      ++opens > maxOpens
        ? new Promise(() => {})
        : driver.open(project, options),
  }
  return {
    driver: limited,
    place,
    info: {
      name: "Fake",
      version: "1",
      provides: [],
      incremental,
      missing: [],
    },
    mismatch: null,
  }
}

/** Changes the sessions of a driver, to make it misbehave. */
export function alter(
  driver: FakeDriver,
  change: (session: Session) => void
): FakeDriver {
  return {
    ...driver,
    async open(project, options) {
      const session = await driver.open(project, options)
      change(session)
      return session
    },
  }
}

/** Replaces the events of every compile of a session. */
export const alterEvents = (
  driver: FakeDriver,
  change: (events: AsyncIterable<CompileEvent>) => AsyncIterable<CompileEvent>
) =>
  alter(driver, (session) => {
    const compile = session.compile.bind(session)
    session.compile = (request) => change(compile(request))
  })

type Setup = Partial<Omit<SchedulerOptions, "engine">> & {
  fake?: FakeDriverOptions
  driver?: FakeDriver
  incremental?: boolean
  place?: EnginePlace
  text?: string
}

/** A scheduler with a fake engine and a viewer that remembers. */
export function start(setup: Setup = {}) {
  const { fake, incremental, place, text, ...options } = setup
  const { driver = createFakeDriver(fake), ...rest } = options
  const previews: PreviewUpdate[] = []
  const scheduler = createScheduler({
    engine: offer(driver, incremental, place),
    alternatives: [],
    project: latexProject(text),
    build,
    mode: "auto",
    ...rest,
  })
  const viewer = (update: PreviewUpdate) => void previews.push(update)
  const detach = scheduler.attachViewer(viewer)

  return {
    scheduler,
    driver,
    previews,
    viewer,
    detach,
    get state() {
      return scheduler.getState()
    },
    /** Such as `open 1`, `compile 1:0` (session and revision) and `close 1`. */
    get calls() {
      return driver.calls.map((call) =>
        call.call === "compile"
          ? `compile ${call.session}:${call.request.revision}`
          : `${call.call} ${call.session}`
      )
    },
    /** What the last compile was asked. */
    get request() {
      const last = driver.calls.findLast(({ call }) => call === "compile")
      return last?.call === "compile" ? last.request : null
    },
  }
}

export const crash = (detail = "boom") =>
  new CompilerError({ reason: "crash", detail })

export const image = projectPath("image.png")

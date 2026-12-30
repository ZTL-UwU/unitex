import {
  createFakeDriver,
  type FakeDriver,
  type FakeDriverOptions,
} from "@unitex/compiler-api/fake"
import type { CompileEvent } from "@unitex/compiler-api"
import {
  createProject,
  hashContent,
  type BlobStore,
  type ContentHash,
  type Project,
} from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import { ApiError, type Client } from "@unitex/server-api"
import { afterEach, describe, expect, test, vi } from "vitest"

import {
  createCompileSession,
  type CompileSession,
  type EngineLoan,
} from "../src/compile-session.ts"
import { createPastBuilds, type PastBuilds } from "../src/past/builds.ts"
import {
  createServerFiles,
  type ServerFiles,
} from "../src/server/server-files.ts"

const target = {
  language: "latex",
  engine: "pdflatex",
  texlive: "2026",
} as const
function projectOf(text: string, picture?: ContentHash): Project {
  const created = createProject({
    target,
    main: "main.tex",
    files: [
      { path: "main.tex", text },
      ...(picture ? [{ path: "a.png", blob: { hash: picture, size: 3 } }] : []),
    ] as never,
  })
  if (!created.ok) throw new Error("Not created")
  return created.project
}

let session: CompileSession
let builds: PastBuilds
let project: Project
let driver: FakeDriver
let files: ServerFiles | null = null
let openAgain: (changes?: Partial<EngineLoan>) => void

/** The present state is "Now", and each moment has a text of its own. */
function open(
  moments: Record<number, string>,
  options: FakeDriverOptions = {},
  blobs: BlobStore = new MemoryBlobStore(),
  picture?: ContentHash
) {
  driver = createFakeDriver(options)
  project = projectOf("Now")
  session = createCompileSession({
    project,
    blobs,
    engines: [{ name: "fake", driver, place: "browser" }],
    override: null,
    shellEscape: false,
    onPageClick: () => {},
    onOpenLink: () => {},
  })
  const all = Object.keys(moments).map(Number)
  const make = (changes: Partial<EngineLoan> = {}) =>
    createPastBuilds({
      loan: { ...session.lend(), ...changes },
      blobs,
      history: () => ({
        projectAt: (moment) => projectOf(moments[moment]!, picture),
      }),
      around: (moment) =>
        all.toSorted((a, b) => Math.abs(a - moment) - Math.abs(b - moment)),
      files,
      previewOptions: () => ({}),
    })
  openAgain = (changes) => void (builds = make(changes))
  openAgain()
}
afterEach(() => {
  builds.close()
  session.close()
  files?.stop()
  files = null
})

const callsOf = (name: string) =>
  driver.calls.filter(({ call }) => call === name)
const liveIsBuilt = () =>
  vi.waitFor(() =>
    expect(session.getState().live).toMatchObject({
      status: "idle",
      result: { ok: true, late: false },
    })
  )
/** The viewer gets the pages before it has drawn them. */
const liveIsShown = async (pages = 1) => {
  await liveIsBuilt()
  await vi.waitFor(() =>
    expect(session.preview.getState().pageCount).toBe(pages)
  )
}
/** An edit gives the document a second page. */
async function expectLiveFollows() {
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(0, "More \\newpage ")
  await vi.waitFor(() => expect(session.preview.getState().pageCount).toBe(2))
}
const isDone = (...moments: number[]) =>
  vi.waitFor(
    () => {
      const { results, building } = builds.getState()
      expect(building).toBeNull()
      expect([...results.keys()]).toEqual(expect.arrayContaining(moments))
    },
    // Reading a file can take three.
    { timeout: 4000 }
  )
/** The engines that were open at the same time, at most. */
function mostOpen() {
  let [open, most] = [0, 0]
  for (const { call } of driver.calls) {
    if (call === "open") most = Math.max(most, ++open)
    if (call === "close") open--
  }
  return most
}
const slow = (ms: number): FakeDriverOptions => ({
  script: async function* (build) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    yield* build.events()
  },
})

test("the live engine ends for an old state, and comes back after", async () => {
  open({ 1: "One", 2: "Two" })
  await liveIsShown()
  builds.want([1, 2], null)
  await isDone(1, 2)
  expect(builds.getState().results.get(1)).toMatchObject({ type: "pages" })
  // Both by the same engine.
  expect(callsOf("open")).toHaveLength(2)
  expect(mostOpen()).toBe(1)
  expect(session.getState().live).toBeNull()
  expect(session.preview.getState().pageCount).toBe(1)

  builds.close()
  await liveIsBuilt()
  expect(callsOf("open")).toHaveLength(3)
  expect(mostOpen()).toBe(1)
  await expectLiveFollows()
})

test("an old state says that it is one, and never lets programs run", async () => {
  open({ 1: "One" })
  await liveIsBuilt()
  builds.want([1], null)
  await isDone(1)
  expect(callsOf("open").at(-1)).toMatchObject({
    options: { clean: true, shellEscape: false },
  })
})

test("the present state is the live preview if that has just this", async () => {
  open({ 1: "One", 5: "Now" })
  await liveIsBuilt()
  builds.want([5], 5)
  await isDone(5)
  expect(callsOf("open")).toHaveLength(1)
  expect(callsOf("close")).toHaveLength(0)
  const result = builds.getState().results.get(5)
  expect(result).toMatchObject({ type: "pages", missing: [] })
  if (result?.type === "pages") expect(result.lines!.size).toBe(1)
  // The editor's preview still follows.
  await expectLiveFollows()
})

/** Does it at once when the state is so for the first time. */
function when(
  isSo: (state: ReturnType<PastBuilds["getState"]>) => boolean,
  act: () => void
) {
  return new Promise<void>((resolve) => {
    const stop = builds.subscribe(() => {
      if (!isSo(builds.getState())) return
      stop()
      act()
      resolve()
    })
  })
}

describe("the editor's preview follows again after closing", () => {
  const steps = {
    "at the start": () => true,
    "when the pages are there, but not their lines": ({
      results,
    }: ReturnType<PastBuilds["getState"]>) => {
      const result = results.get(5)
      return result?.type === "pages" && result.lines === null
    },
    "at the end": ({ building, results }: ReturnType<PastBuilds["getState"]>) =>
      results.has(5) && building === null,
  }
  const edit = () => {
    const { main } = project.view
    if (main?.kind === "text") main.text.insert(0, "Early ")
  }
  const borrow = { 5: "Now", 6: "Now" }
  for (const [name, isSo] of Object.entries(steps)) {
    test(`${name}`, async () => {
      open(borrow, slow(30))
      await liveIsShown()
      const closed = when(isSo, () => builds.close())
      builds.want([5], 5)
      await closed
      await expectLiveFollows()
    })

    test(`${name}, opened again at once`, async () => {
      open(borrow, slow(30))
      await liveIsShown()
      const again = when(isSo, () => {
        builds.close()
        openAgain()
        builds.want([5], 5)
      })
      builds.want([5], 5)
      await again
      await isDone(5)
      builds.close()
      await expectLiveFollows()
    })

    test(`${name}, with an edit before`, async () => {
      open(borrow, slow(30))
      await liveIsShown()
      const closed = when(isSo, () => {
        edit()
        builds.close()
      })
      builds.want([5], 5)
      await closed
      await expectLiveFollows()
    })
  }

  test("while the live build runs for the borrower", async () => {
    open(borrow, slow(60))
    await liveIsShown()
    builds.want([5], 5)
    await vi.waitFor(() =>
      expect(session.getState().live!.status).toBe("compiling")
    )
    builds.close()
    await expectLiveFollows()
  })

  test("when someone else borrows it, and does not close", async () => {
    open(borrow, slow(30))
    await liveIsShown()
    builds.want([5], 5)
    await vi.waitFor(() =>
      expect(session.getState().live!.status).toBe("compiling")
    )
    session.lend()
    await expectLiveFollows()
  })
})

describe("nothing goes round when the engine is gone", () => {
  /** A loop without pauses would never let this end. */
  const pause = () => new Promise((resolve) => setTimeout(resolve, 50))

  test("the session closes first", async () => {
    open({ 1: "One", 2: "Two" })
    await liveIsBuilt()
    builds.want([1], null)
    await isDone(1)
    session.close()
    builds.want([2], null)
    await pause()
    expect(builds.getState().building).toBeNull()
    expect(builds.getState().results.has(2)).toBe(false)
  })

  test("during a build", async () => {
    open({ 1: "One", 2: "Two" }, slow(30))
    await liveIsBuilt()
    builds.want([1, 2], null)
    await vi.waitFor(() =>
      expect(builds.getState().building?.stage).toBe("running")
    )
    session.close()
    await pause()
    expect(builds.getState().building).toBeNull()
  })

  test("an engine that never answers is an error", async () => {
    open({ 1: "One", 2: "Two" })
    await liveIsBuilt()
    // Nobody says that it has ended.
    openAgain({ ended: new AbortController().signal })
    builds.want([1], null)
    await isDone(1)
    session.close()
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
    builds.want([2], null)
    await isDone(2)
    quiet.mockRestore()
    expect(builds.getState().results.get(2)).toMatchObject({
      type: "none",
      why: { type: "failed" },
    })
  })

  test("a second loan ends the first", async () => {
    open({ 1: "One", 2: "Two" })
    await liveIsBuilt()
    builds.want([1], null)
    await isDone(1)
    session.lend().close()
    builds.want([2], null)
    await pause()
    expect(builds.getState().building).toBeNull()
    await liveIsBuilt()
  })
})

test("fast switching builds only the last one", async () => {
  open({ 1: "One", 2: "Two", 3: "Three", 4: "Four", 5: "Five" }, slow(100))
  await liveIsBuilt()
  for (const moment of [1, 2, 3, 4, 5]) {
    builds.want([moment], null)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await isDone(5)
  expect([...builds.getState().results.keys()]).toEqual([5])
  // Those before it were stopped.
  expect(callsOf("cancel").length).toBeGreaterThan(0)
  expect(mostOpen()).toBe(1)
})

test("going back to a finished state builds nothing", async () => {
  open({ 1: "One", 2: "Two" })
  await liveIsBuilt()
  builds.want([1], null)
  await isDone(1)
  builds.want([2], null)
  await isDone(2)
  const count = callsOf("compile").length
  builds.want([1], null)
  expect(builds.getState().results.get(1)).toMatchObject({ type: "pages" })
  await isDone(1)
  expect(callsOf("compile")).toHaveLength(count)
})

/** Errors leave no pages, as with Typst. */
const strict: FakeDriverOptions = {
  script: function* (build) {
    for (const event of build.events()) {
      const main = [...build.files.values()][0]
      const isBad = main?.kind === "text" && main.text.includes("fake-error")
      if (!(isBad && event.type === "preview")) yield event
    }
  },
}

test("a state that does not build has the nearest that does", async () => {
  open({ 1: "One", 4: "fake-error: no", 5: "Oh\nfake-error: bad" }, strict)
  await liveIsBuilt()
  builds.want([5], null)
  await isDone(5, 1)
  const { results, nearest } = builds.getState()
  expect(results.get(5)).toMatchObject({
    type: "none",
    why: {
      type: "errors",
      errors: [{ message: "bad", range: { line: 2 } }],
    },
  })
  expect(nearest.get(5)).toEqual({ moment: 1, isSearching: false })
  expect(results.has(4)).toBe(false)
})

test("the search for one that builds has an end, and can be stopped", async () => {
  const bad = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [i + 1, `fake-error: ${i}`])
  )
  open(bad, {
    script: async function* (build) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      yield* strict.script!(build) as Iterable<CompileEvent>
    },
  })
  await liveIsBuilt()
  const before = callsOf("compile").length
  builds.want([15], null)
  await isDone(15)
  expect(builds.getState().nearest.get(15)).toEqual({
    moment: null,
    isSearching: false,
  })
  // Each once more from nothing, if it was not the first.
  expect(callsOf("compile").length - before).toBeLessThanOrEqual(12)

  builds.want([30], null)
  await vi.waitFor(() =>
    expect(builds.getState().nearest.get(30)?.isSearching).toBe(true)
  )
  builds.stopSearch(30)
  expect(builds.getState().nearest.get(30)?.isSearching).toBe(false)
  await isDone(30)
})

test("the present state is finished while people go on writing", async () => {
  open({ 1: "One", 2: "Two", 3: "Three" }, slow(100))
  await liveIsBuilt()
  builds.want([1], 1)
  await vi.waitFor(() => expect(builds.getState().building?.moment).toBe(1))
  builds.want([2], 2)
  await vi.waitFor(() => expect(builds.getState().lastNow).toBe(1))
  expect(builds.getState().results.get(1)).toMatchObject({ type: "pages" })
  await isDone(2)
  expect(builds.getState().lastNow).toBe(2)
})

describe("a picture that is only on the server", () => {
  const bytes = new Uint8Array([1, 2, 3])
  /** How the server answers a download. */
  let answer: () => Promise<Uint8Array>
  let downloads: number
  const notThere = async () => {
    throw new ApiError(404, "not-found", "Not there")
  }

  async function openWith(
    first: typeof answer,
    { moments = { 1: "One" } as Record<number, string>, online = true } = {}
  ) {
    answer = first
    downloads = 0
    files = createServerFiles({
      client: {
        findMissingFiles: async () => ({ missing: [] }),
        downloadFile: () => {
          downloads++
          return answer()
        },
      } as unknown as Client,
      scope: "test",
      project: "test" as never,
      local: new MemoryBlobStore(),
      onServer: [],
      isAdmitted: async () => true,
      onAnswer: () => {},
    })
    files.setConnected(online)
    open(moments, strict, files.blobs, await hashContent(bytes as never))
    await liveIsBuilt()
  }
  const missing = (moment: number) =>
    builds.getState().results.get(moment)?.missing

  test("nothing waits for it offline", async () => {
    await openWith(async () => bytes, { online: false })
    builds.want([1], null)
    await isDone(1)
    expect(missing(1)).toEqual(["a.png"])
    expect(downloads).toBe(0)
  })

  test("nor when the server does not have it, for any state", async () => {
    await openWith(notThere, {
      moments: { 1: "One", 4: "fake-error: no", 5: "fake-error: bad" },
    })
    builds.want([5], null)
    await isDone(5, 1)
    expect(builds.getState().nearest.get(5)?.moment).toBe(1)
    expect(downloads).toBe(1)
  })

  test("it waits for a slow one", async () => {
    let arrive = () => {}
    await openWith(
      () => new Promise((resolve) => (arrive = () => resolve(bytes)))
    )
    builds.want([1], null)
    await vi.waitFor(
      () => expect(builds.getState().building?.stage).toBe("files"),
      { timeout: 4000 }
    )
    arrive()
    await isDone(1)
    expect(missing(1)).toEqual([])
    expect(downloads).toBe(1)
  })

  test("one that comes too late is put in, and waited for only once", async () => {
    let arrive = () => {}
    await openWith(
      () => new Promise((resolve) => (arrive = () => resolve(bytes))),
      { moments: { 1: "One", 2: "Two" } }
    )
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 20 })
    try {
      builds.want([1], null)
      await vi.waitFor(
        () => expect(builds.getState().building?.stage).toBe("files"),
        { timeout: 4000 }
      )
      await vi.advanceTimersByTimeAsync(21_000)
    } finally {
      vi.useRealTimers()
    }
    await isDone(1)
    expect(missing(1)).toEqual(["a.png"])
    builds.want([1, 2], null)
    await isDone(1, 2)
    arrive()
    await vi.waitFor(() => {
      expect(missing(1)).toEqual([])
      expect(missing(2)).toEqual([])
    })
  })

  test("a state without it is built again with a connection", async () => {
    await openWith(async () => bytes, { online: false })
    builds.want([1], null)
    await isDone(1)
    expect(missing(1)).toEqual(["a.png"])
    files!.setConnected(true)
    await vi.waitFor(() => expect(missing(1)).toEqual([]))
  })
})

test("a crash is told, and can be tried again", async () => {
  let isBroken = false
  open(
    { 1: "One" },
    {
      script: (build) =>
        isBroken
          ? [
              {
                type: "failed",
                revision: build.revision,
                reason: "memory",
                detail: "",
              } as never,
            ]
          : build.events(),
    }
  )
  await liveIsBuilt()
  isBroken = true
  builds.want([1], null)
  await isDone(1)
  expect(builds.getState().results.get(1)).toMatchObject({
    type: "none",
    why: { type: "failed", failure: { failure: { reason: "memory" } } },
  })
  isBroken = false
  builds.retry(1)
  await isDone(1)
  expect(builds.getState().results.get(1)).toMatchObject({ type: "pages" })
})

test("closing during a build leaves only the live engine", async () => {
  open({ 1: "One" }, slow(50))
  await liveIsBuilt()
  builds.want([1], null)
  await vi.waitFor(() => expect(callsOf("open")).toHaveLength(2))
  builds.close()
  await liveIsBuilt()
  expect(mostOpen()).toBe(1)
  expect(callsOf("open").length - callsOf("close").length).toBe(1)
})

import {
  createFakeDriver,
  type FakeDriver,
  type FakeDriverOptions,
} from "@unitex/compiler-api/fake"
import type { CompileEvent } from "@unitex/compiler-api"
import {
  createProject,
  type BlobStore,
  type Project,
} from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import { afterEach, expect, test, vi } from "vitest"

import {
  createCompileSession,
  type CompileSession,
} from "../src/compile-session.ts"
import { createPastBuilds, type PastBuilds } from "../src/past/builds.ts"

const target = {
  language: "latex",
  engine: "pdflatex",
  texlive: "2026",
} as const
function projectOf(text: string, picture?: Uint8Array): Project {
  const created = createProject({
    target,
    main: "main.tex",
    files: [
      { path: "main.tex", text },
      ...(picture
        ? [{ path: "a.png", blob: { hash: "a".repeat(64), size: 3 } }]
        : []),
    ] as never,
  })
  if (!created.ok) throw new Error("Not created")
  return created.project
}

let session: CompileSession
let builds: PastBuilds
let project: Project
let driver: FakeDriver
const files = { listener: () => {} }

/** The present state is "Now", and each moment has a text of its own. */
function open(
  moments: Record<number, string>,
  options: FakeDriverOptions = {},
  blobs: BlobStore = new MemoryBlobStore(),
  picture?: Uint8Array
) {
  driver = createFakeDriver(options)
  project = projectOf("Now", picture)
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
  builds = createPastBuilds({
    loan: session.lend(),
    blobs,
    history: () => ({
      projectAt: (moment) => projectOf(moments[moment]!, picture),
    }),
    around: (moment) =>
      all.toSorted((a, b) => Math.abs(a - moment) - Math.abs(b - moment)),
    files: picture
      ? {
          subscribe(listener) {
            files.listener = listener
            return () => {}
          },
        }
      : null,
    previewOptions: () => ({}),
  })
}
afterEach(() => {
  builds.close()
  session.close()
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
const isDone = (...moments: number[]) =>
  vi.waitFor(() => {
    const { results, building } = builds.getState()
    expect(building).toBeNull()
    expect([...results.keys()]).toEqual(expect.arrayContaining(moments))
  })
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
  await liveIsBuilt()
  const pages = session.preview.getState().pageCount
  builds.want([1, 2], null)
  await isDone(1, 2)
  expect(builds.getState().results.get(1)).toMatchObject({ type: "pages" })
  // Both by the same engine.
  expect(callsOf("open")).toHaveLength(2)
  expect(mostOpen()).toBe(1)
  expect(session.getState().live).toBeNull()
  expect(session.preview.getState().pageCount).toBe(pages)

  builds.close()
  await liveIsBuilt()
  expect(callsOf("open")).toHaveLength(3)
  expect(mostOpen()).toBe(1)
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(0, "More ")
  await vi.waitFor(() =>
    expect(session.getState().live!.result!.revision).toBeGreaterThan(0)
  )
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
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(3, " \\newpage more")
  await vi.waitFor(() => expect(session.preview.getState().pageCount).toBe(2))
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

test("waits for a file that is still on its way", async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const store = { has: false }
  const blobs = {
    get: async () => (store.has ? bytes : null),
  } as unknown as BlobStore
  open({ 1: "One" }, {}, blobs, bytes)
  builds.want([1], null)
  await vi.waitFor(() =>
    expect(builds.getState().building?.stage).toBe("files")
  )
  store.has = true
  files.listener()
  await isDone(1)
  expect(builds.getState().results.get(1)).toMatchObject({ missing: [] })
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

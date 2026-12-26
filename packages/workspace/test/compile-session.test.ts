import { createFakeDriver, type FakeDriver } from "@unitex/compiler-api/fake"
import { createProject } from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import type { PreviewOptions } from "@unitex/preview"
import { afterEach, expect, test, vi } from "vitest"

import {
  createCompileSession,
  type AvailableEngine,
  type CompileSession,
} from "../src/compile-session.ts"

/** In place of the viewer, which has tests of its own. */
const viewer = vi.hoisted(() => ({
  options: null as unknown as PreviewOptions,
  show: vi.fn(),
}))
vi.mock("@unitex/preview", () => ({
  createPreview: (options: PreviewOptions) => {
    viewer.options = options
    return { show: viewer.show, dispose: () => {} }
  },
}))

const exact = () => createFakeDriver({ id: "exact" })
const approximate = () =>
  createFakeDriver({
    id: "approximate",
    info: {
      provides: [{ language: "latex", engine: "xelatex", texlive: "2026" }],
    },
  })

let session: CompileSession
function open(
  drivers: Partial<Record<AvailableEngine["place"], FakeDriver>>,
  more: readonly AvailableEngine[] = []
) {
  const created = createProject({
    target: { language: "latex", engine: "pdflatex", texlive: "2026" },
    main: "main.tex",
    files: [{ path: "main.tex", text: "Hello" }],
  })
  if (!created.ok) throw new Error("Not created")
  const { project } = created
  session = createCompileSession({
    project,
    blobs: new MemoryBlobStore(),
    engines: [
      ...Object.entries(drivers).map(([place, driver]) => ({
        name: driver.id,
        driver,
        place: place as AvailableEngine["place"],
      })),
      ...more,
    ],
    override: null,
    shellEscape: false,
    hasExperiments: false,
    onPageClick: () => {},
    onOpenLink: () => {},
  })
  return project
}
const isBuilt = () =>
  vi.waitFor(() => {
    expect(session.getState().live).toMatchObject({
      status: "idle",
      result: { ok: true, late: false },
    })
  })
const callsOf = (driver: FakeDriver, name: string) =>
  driver.calls.filter(({ call }) => call === name)

afterEach(() => {
  session.close()
  viewer.show.mockClear()
})

test("makes the PDF that people keep with the exact engine", async () => {
  const drivers = { browser: approximate(), local: exact() }
  open(drivers)
  await isBuilt()
  expect(session.getState().choice!.chosen!.driver.id).toBe("approximate")
  const { data, engine } = await session.exportPdf()
  expect(data).not.toBeNull()
  expect(engine.driver.id).toBe("exact")
  expect(callsOf(drivers.browser, "export")).toHaveLength(0)
  // It is closed at once, and the preview's stays.
  await vi.waitFor(() =>
    expect(callsOf(drivers.local, "close")).toHaveLength(1)
  )
  expect(callsOf(drivers.browser, "close")).toHaveLength(0)
})

test("starts again with other options when programs may run, and once", async () => {
  const driver = exact()
  open({ local: driver })
  await isBuilt()
  session.setShellEscape(false)
  session.setShellEscape(true)
  await vi.waitFor(() => expect(callsOf(driver, "open")).toHaveLength(2))
  await isBuilt()
  expect(callsOf(driver, "close")).toHaveLength(1)
  expect(callsOf(driver, "open")).toMatchObject([
    { options: { shellEscape: false } },
    { options: { shellEscape: true } },
  ])
})

test("uses an experimental engine only while that is turned on", async () => {
  const driver = exact()
  open({ browser: approximate() }, [
    { name: "New", driver, place: "browser", isExperimental: true },
  ])
  const chosen = () => session.getState().choice?.chosen?.driver.id
  await isBuilt()
  expect(chosen()).toBe("approximate")
  // Also not for the PDF, although it would be the better one for that.
  expect((await session.exportPdf()).engine.driver.id).toBe("approximate")
  expect(session.getState().choice!.alternatives).toEqual([])
  expect(callsOf(driver, "probe")).toHaveLength(0)

  session.setExperiments(true)
  await vi.waitFor(() => expect(chosen()).toBe("exact"))
  session.setExperiments(false)
  await vi.waitFor(() => expect(chosen()).toBe("approximate"))
  await vi.waitFor(() => expect(callsOf(driver, "close")).toHaveLength(1))
})

test("ignores an experimental engine that was chosen while that was on", async () => {
  const driver = exact()
  open({ local: approximate() }, [
    { name: "New", driver, place: "browser", isExperimental: true },
  ])
  const ref = { id: "exact", place: "browser" as const }
  session.setOverride(ref)
  await isBuilt()
  expect(session.getState().choice).toMatchObject({
    chosen: { driver: { id: "approximate" } },
    problem: null,
  })
  // It is still remembered.
  session.setExperiments(true)
  await vi.waitFor(() =>
    expect(session.getState().choice?.chosen?.driver.id).toBe("exact")
  )
})

test("makes the PDF with the preview's engine if that is the same", async () => {
  const driver = exact()
  const project = open({ browser: driver })
  await isBuilt()
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(5, " you")
  const { data } = await session.exportPdf()
  expect(data).not.toBeNull()
  expect(callsOf(driver, "open")).toHaveLength(1)
  expect(callsOf(driver, "close")).toHaveLength(0)
  // With the text of the last key.
  const names = driver.calls.map(({ call }) => call)
  expect(names.lastIndexOf("update")).toBeLessThan(names.indexOf("export"))
  expect(names).toContain("update")
})

test("starts the viewer again with every page when it asks", async () => {
  const driver = exact()
  open({ browser: driver })
  await isBuilt()
  const before = viewer.show.mock.calls.length
  viewer.options.onNeedFull()
  await vi.waitFor(() =>
    expect(viewer.show.mock.calls.length).toBeGreaterThan(before)
  )
  const last = callsOf(driver, "compile").at(-1)
  expect(last).toMatchObject({ request: { fullPreview: true } })
})

test("tells the engine what is in view and where the caret rests", async () => {
  const driver = exact()
  const project = open({ browser: driver })
  await isBuilt()
  const view = { viewport: { first: 0, last: 0 }, scale: 2 }
  viewer.options.onView!(view)
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(5, " you")
  await vi.waitFor(() =>
    expect(callsOf(driver, "compile").at(-1)).toMatchObject({ request: view })
  )

  await isBuilt()
  const location = { path: main!.path, line: 1, column: 3 }
  session.prepare(location)
  await vi.waitFor(() =>
    expect(callsOf(driver, "prepare")).toMatchObject([{ location }])
  )
})

test("builds nothing if it is stopped before there is an engine", async () => {
  const driver = exact()
  let answer = () => {}
  const probed = new Promise<void>((resolve) => (answer = resolve))
  const { probe } = driver
  driver.probe = async () => (await probed, probe.call(driver))
  const project = open({ local: driver })
  await vi.waitFor(() => expect(session.getState().choice).toBeNull())
  session.stop()
  answer()
  await vi.waitFor(() =>
    expect(session.getState().live).toMatchObject({
      status: "idle",
      result: null,
    })
  )
  expect(callsOf(driver, "compile")).toHaveLength(0)
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(5, " you")
  await isBuilt()
})

test("warns only when the chosen LuaLaTeX preview conflicts with the target or source", async () => {
  const driver = createFakeDriver({
    id: "rtex",
    info: {
      provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
    },
  })
  const project = open({ browser: exact() }, [
    { name: "realtime-tex", driver, place: "browser", isExperimental: true },
  ])
  const mismatch = () => session.getState().luaMismatch
  await isBuilt()
  expect(mismatch()).toBe(false)
  session.setExperiments(true)
  session.setOverride({ id: "rtex", place: "browser" })
  await vi.waitFor(() => expect(mismatch()).toBe(true))
  project.setTarget({ language: "latex", engine: "lualatex", texlive: "2026" })
  await vi.waitFor(() => expect(mismatch()).toBe(false))
  const { main } = project.view
  if (main?.kind !== "text") return expect.fail("No main file")
  main.text.insert(0, "\\RequireXeTeX\n")
  await vi.waitFor(() => expect(mismatch()).toBe(true))
  main.text.insert(0, "%")
  await vi.waitFor(() => expect(mismatch()).toBe(false))
  project.setTarget({ language: "latex", engine: "xelatex", texlive: "2026" })
  await vi.waitFor(() => expect(mismatch()).toBe(true))
  session.setExperiments(false)
  await vi.waitFor(() => expect(mismatch()).toBe(false))
})

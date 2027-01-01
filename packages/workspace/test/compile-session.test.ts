import { createFakeDriver, type FakeDriver } from "@unitex/compiler-api/fake"
import { CompilerError } from "@unitex/compiler-api"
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

test("makes the PDF with the chosen engine if others do no better", async () => {
  const chosen = createFakeDriver({ id: "chosen" })
  const first = exact()
  open({ browser: first }, [
    { name: "Chosen", driver: chosen, place: "browser" },
  ])
  await isBuilt()
  expect((await session.exportPdf()).engine.driver.id).toBe("exact")
  session.setOverride({ id: "chosen", place: "browser" })
  await vi.waitFor(() => expect(callsOf(chosen, "compile")).toHaveLength(1))
  await isBuilt()
  expect((await session.exportPdf()).engine.driver.id).toBe("chosen")
  // At most one of them has its memory.
  expect(callsOf(first, "open")).toHaveLength(1)
  expect(callsOf(first, "close")).toHaveLength(1)
  expect(callsOf(chosen, "open")).toHaveLength(1)
})

test("makes the PDF with the chosen engine of several that are not exact", async () => {
  const [first, chosen] = ["first", "chosen"].map((id) =>
    createFakeDriver({
      id,
      info: {
        provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
      },
    })
  ) as [FakeDriver, FakeDriver]
  const local = exact()
  let isInstalled = false
  const { probe } = local
  local.probe = async () => {
    if (!isInstalled) throw new Error("Not yet")
    return probe.call(local)
  }
  // For a document of pdfLaTeX.
  open({ browser: first, local }, [
    { name: "Chosen", driver: chosen, place: "browser" },
  ])
  await isBuilt()
  session.setOverride({ id: "chosen", place: "browser" })
  await vi.waitFor(() => expect(callsOf(chosen, "compile")).toHaveLength(1))
  await isBuilt()
  expect((await session.exportPdf()).engine.driver.id).toBe("chosen")
  expect(callsOf(first, "export")).toHaveLength(0)

  isInstalled = true
  session.lookForEngines()
  await vi.waitFor(() =>
    expect(session.getState().finalChoice!.chosen!.driver.id).toBe("exact")
  )
  expect(session.getState().choice!.chosen!.driver.id).toBe("chosen")
  expect((await session.exportPdf()).engine.driver.id).toBe("exact")
})

test("asks an engine again that lacks something once it is opened", async () => {
  const chosen = createFakeDriver({ id: "chosen" })
  const missing = [{ kind: "toolchain" as const, name: "Its format" }]
  let isMissing = true
  let isKnown = false
  const { probe, open: start } = chosen
  chosen.probe = async () => ({
    ...(await probe.call(chosen)),
    missing: isKnown ? missing : [],
  })
  let opened = 0
  chosen.open = async (...input) => {
    opened++
    isKnown = isMissing
    if (!isMissing) return start.apply(chosen, input)
    throw new CompilerError({ reason: "missing", detail: "", missing })
  }
  const first = exact()
  const project = open({ browser: first }, [
    { name: "Chosen", driver: chosen, place: "browser" },
  ])
  await isBuilt()
  const choose = (id: string) => session.setOverride({ id, place: "browser" })
  const ids = () => session.getState().choice!.unavailable.map(({ id }) => id)
  choose("chosen")
  await vi.waitFor(() => expect(ids()).toEqual(["chosen"]))
  const { live, choice, finalChoice } = session.getState()
  expect(live!.failure).toMatchObject({
    failure: { reason: "missing", missing },
    offers: [{ driver: { id: "exact" } }],
  })
  expect(choice!.chosen!.driver.id).toBe("chosen")
  // There still is a PDF.
  expect(finalChoice!.chosen!.driver.id).toBe("exact")
  const { main } = project.view
  if (main?.kind === "text") main.text.insert(5, " you")
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(opened).toBe(1)

  choose("exact")
  await isBuilt()
  expect(ids()).toEqual(["chosen"])
  expect(opened).toBe(1)

  // It is there when someone looks again.
  isKnown = false
  choose("chosen")
  await vi.waitFor(() =>
    expect(session.getState().live!.failure).not.toBeNull()
  )
  isMissing = false
  session.build()
  await isBuilt()
  await vi.waitFor(() => expect(ids()).toEqual([]))
  expect(opened).toBe(3)
})

test("offers an engine that answers only when they are asked again", async () => {
  const chosen = createFakeDriver({ id: "chosen" })
  const missing = [{ kind: "toolchain" as const, name: "Its format" }]
  const { probe } = chosen
  let isKnown = false
  chosen.probe = async () => ({
    ...(await probe.call(chosen)),
    missing: isKnown ? missing : [],
  })
  const late = createFakeDriver({ id: "late" })
  const answer = late.probe
  late.probe = async () => {
    if (!isKnown) throw new Error("Not yet")
    return answer.call(late)
  }
  chosen.open = async () => {
    isKnown = true
    throw new CompilerError({ reason: "missing", detail: "", missing })
  }
  open({ browser: chosen, local: late })
  await vi.waitFor(() =>
    expect(session.getState().choice).toMatchObject({
      chosen: { driver: { id: "chosen" } },
      alternatives: [{ driver: { id: "late" } }],
      unavailable: [{ id: "chosen" }],
    })
  )
  expect(callsOf(late, "open")).toHaveLength(0)
})

test.each(["rtex", "tex"])(
  "warns only when the LuaLaTeX preview by %s conflicts with the target or source",
  async (id) => {
    const driver = createFakeDriver({
      id,
      info: {
        provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
      },
    })
    const project = open({ browser: exact() }, [
      { name: "Lua", driver, place: "browser" },
    ])
    const mismatch = () => session.getState().luaMismatch
    await isBuilt()
    expect(mismatch()).toBe(false)
    session.setOverride({ id, place: "browser" })
    await vi.waitFor(() => expect(mismatch()).toBe(true))
    project.setTarget({
      language: "latex",
      engine: "lualatex",
      texlive: "2026",
    })
    await vi.waitFor(() => expect(mismatch()).toBe(false))
    const { main } = project.view
    if (main?.kind !== "text") return expect.fail("No main file")
    main.text.insert(0, "\\RequireXeTeX\n")
    await vi.waitFor(() => expect(mismatch()).toBe(true))
    main.text.insert(0, "%")
    await vi.waitFor(() => expect(mismatch()).toBe(false))
    project.setTarget({ language: "latex", engine: "xelatex", texlive: "2026" })
    await vi.waitFor(() => expect(mismatch()).toBe(true))
    session.setOverride(null)
    await vi.waitFor(() => expect(mismatch()).toBe(false))
  }
)

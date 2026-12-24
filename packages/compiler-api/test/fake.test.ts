import { projectPath } from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import { createFakeDriver, type FakeBuild } from "../src/fake.ts"
import {
  CompilerError,
  type CompileEvent,
  type FailureReason,
  type Preview,
} from "../src/index.ts"
import {
  collect,
  latexProject,
  main,
  options,
  typstMain,
  typstProject,
  write,
} from "./samples.ts"

const types = (events: CompileEvent[]) => events.map(({ type }) => type)

const previews = (events: CompileEvent[]) =>
  events.flatMap((event) => (event.type === "preview" ? [event.output] : []))

/** The pages of each preview. */
const pages = (events: CompileEvent[]) =>
  previews(events).map((output) =>
    "pages" in output ? output.pages.map(({ page }) => page) : []
  )

/** A promise that the test settles. */
function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { open, opened }
}

describe("without a script", () => {
  test("a build has progress, log, diagnostics, preview and done", async () => {
    const session = await createFakeDriver().open(latexProject(), options)
    const events = await collect(session.compile({ revision: 0 }))
    expect(types(events)).toEqual([
      "progress",
      "log",
      "diagnostics",
      "preview",
      "done",
    ])
    const [preview] = previews(events)
    expect(preview).toMatchObject({ full: true, complete: true, pageCount: 2 })
    expect(JSON.stringify(preview)).toContain("Second page")
  })

  test("the same calls give the same events", async () => {
    const run = async () => {
      const session = await createFakeDriver().open(latexProject(), options)
      const first = await collect(session.compile({ revision: 0 }))
      session.update([write("a\n\\newpage\nb % fake-warning: hm")])
      return [first, await collect(session.compile({ revision: 1 }))]
    }
    expect(await run()).toEqual(await run())
  })

  test.each<FailureReason>(["crash", "timeout", "memory", "missing"])(
    "a document can cause %s",
    async (reason) => {
      const project = latexProject(`Hi % fake-${reason}: details`)
      const session = await createFakeDriver().open(project, options)
      const events = await collect(session.compile({ revision: 5 }))
      expect(events.at(-1)).toMatchObject({
        type: "failed",
        revision: 5,
        reason,
        detail: "details",
      })
      await expect(session.commands!()).rejects.toThrow("failed")
      await session.close()
    }
  )

  test("errors and warnings name their file and line", async () => {
    const other = projectPath("a/b.tex")
    const session = await createFakeDriver().open(latexProject(), options)
    session.update([write("ok\nx fake-error: Bad", other)])
    const events = await collect(session.compile({ revision: 1 }))
    expect(events).toContainEqual({
      type: "diagnostics",
      items: [
        {
          severity: "error",
          message: "Bad",
          file: { in: "project", path: other },
          range: { line: 2, column: 3 },
          hints: [],
        },
      ],
    })
    expect(events.at(-1)).toMatchObject({ type: "done", ok: false })
    expect(previews(events)).toHaveLength(1)
  })

  test("Typst shows nothing after an error", async () => {
    const driver = createFakeDriver({ language: "typst" })
    const session = await driver.open(typstProject(), options)
    session.update([write("// fake-error: Bad", typstMain)])
    const events = await collect(session.compile({ revision: 1 }))
    expect(previews(events)).toEqual([])
    expect((await session.export("pdf")).data).toBeNull()
  })

  test("only changed pages are sent, visible ones first", async () => {
    const session = await createFakeDriver().open(
      latexProject("a\n\\newpage\nb\n\\newpage\nc"),
      options
    )
    const viewport = { first: 1, last: 1 }
    const first = await collect(session.compile({ revision: 0, viewport }))
    expect(pages(first)).toEqual([[1], [0, 2]])
    expect(previews(first)).toMatchObject([
      { full: true, complete: false },
      { full: false, complete: true },
    ])

    session.update([write("a\n\\newpage\nB\n\\newpage\nc")])
    expect(pages(await collect(session.compile({ revision: 1 })))).toEqual([
      [1],
    ])
    session.update([write("a")])
    const shorter = await collect(session.compile({ revision: 2 }))
    expect(previews(shorter)).toMatchObject([{ pages: [], pageCount: 1 }])
  })

  test("bitmap pages are drawn when visible or asked for", async () => {
    const driver = createFakeDriver({ preview: "bitmap-pages" })
    const session = await driver.open(latexProject(), options)
    const viewport = { first: 0, last: 0 }
    const events = await collect(
      session.compile({ revision: 0, viewport, scale: 2 })
    )
    const images = previews(events).flatMap((output) =>
      output.kind === "bitmap-pages" ? output.pages.map((p) => p.image) : []
    )
    expect(images[0]).toMatchObject({ page: 0, bitmap: { width: 1190 } })
    expect(images[1]).toBeNull()
    expect(await session.drawPages!([1], 3)).toMatchObject([
      { page: 1, scale: 3 },
    ])
  })
})

describe("with a script", () => {
  test("it can send every event and every preview", async () => {
    const outputs: Preview[] = [
      {
        kind: "svg-pages",
        full: true,
        complete: true,
        pageCount: 0,
        incomplete: false,
        pages: [],
      },
      { kind: "typst-vector", full: true, data: new Uint8Array([1]) },
      { kind: "pdf", data: new Uint8Array([2]) },
    ]
    function* script({ revision }: FakeBuild): Generator<CompileEvent> {
      yield { type: "progress", stage: "queued" }
      yield { type: "progress", stage: "loading" }
      yield { type: "log", text: "half a li" }
      yield { type: "log", text: "ne\n" }
      yield { type: "diagnostics", items: [] }
      for (const output of outputs) yield { type: "preview", revision, output }
      yield { type: "done", revision, ok: true }
    }
    const session = await createFakeDriver({ script }).open(
      latexProject(),
      options
    )
    const events = await collect(session.compile({ revision: 7 }))
    expect(events.slice(0, 5)).toEqual(
      [...script({ revision: 7 } as FakeBuild)].slice(0, 5)
    )
    expect(previews(events)).toEqual(outputs)
    expect(events.at(-1)).toEqual({ type: "done", revision: 7, ok: true })
  })

  test("a slow build waits for the test, and its result can be late", async () => {
    const { open, opened } = gate()
    const driver = createFakeDriver({
      async *script(build) {
        if (build.revision === 1) await opened
        yield* build.events()
      },
    })
    const session = await driver.open(latexProject(), options)
    session.update([write("one")])
    const slow = collect(session.compile({ revision: 1 }))

    // The owner's count moves on while the build of revision 1 still runs.
    session.update([write("two")])
    const current = 2
    expect(() => session.compile({ revision: 2 })).toThrow(CompilerError)
    open()

    const events = await slow
    expect(events.at(-1)).toEqual({ type: "done", revision: 1, ok: true })
    expect((events.at(-1) as { revision: number }).revision).toBeLessThan(
      current
    )
    expect(JSON.stringify(previews(events))).toContain("one")
    const next = await collect(session.compile({ revision: current }))
    expect(JSON.stringify(previews(next))).toContain("two")
  })

  test("cancel stops a build that would never end", async () => {
    const driver = createFakeDriver({
      async *script(build) {
        yield { type: "log", text: "started" }
        if (build.number === 1) await new Promise(() => {})
        yield* build.events()
      },
    })
    const session = await driver.open(latexProject(), options)
    const events: CompileEvent[] = []
    for await (const event of session.compile({ revision: 0 })) {
      events.push(event)
      session.cancel()
    }
    expect(events).toEqual([
      { type: "log", text: "started" },
      { type: "cancelled", revision: 0 },
    ])
    const next = await collect(session.compile({ revision: 0 }))
    expect(next.at(-1)!.type).toBe("done")
  })

  test("the build after a cancelled one sends every page again", async () => {
    const session = await createFakeDriver().open(latexProject(), options)
    await collect(session.compile({ revision: 0 }))
    const stream = session.compile({ revision: 0 })
    session.cancel()
    expect(types(await collect(stream))).toEqual(["cancelled"])
    const next = await collect(session.compile({ revision: 0 }))
    expect(previews(next)).toMatchObject([{ full: true, pageCount: 2 }])
  })

  test("it can crash once and work in the next session", async () => {
    const driver = createFakeDriver({
      *script(build) {
        if (build.number > 1) yield* build.events()
        else {
          const { revision } = build
          yield { type: "failed", revision, reason: "crash", detail: "boom" }
        }
      },
    })
    const last = []
    for (let i = 0; i < 2; i++) {
      const session = await driver.open(latexProject(), options)
      last.push((await collect(session.compile({ revision: 0 }))).at(-1)!.type)
      await session.close()
    }
    expect(last).toEqual(["failed", "done"])
    expect(
      driver.calls.map(({ session, call }) => `${session} ${call}`)
    ).toEqual([
      "1 open",
      "1 compile",
      "1 close",
      "2 open",
      "2 compile",
      "2 close",
    ])
  })

  test("a script without a last event is a mistake in the test", async () => {
    const driver = createFakeDriver({ script: () => [] })
    const session = await driver.open(latexProject(), options)
    await expect(collect(session.compile({ revision: 0 }))).rejects.toThrow(
      "no last event"
    )
  })
})

test("open and probe can report a missing toolchain", async () => {
  const missing = [{ kind: "toolchain" as const, name: "latexmk" }]
  const driver = createFakeDriver({
    info: { missing, provides: [] },
    onOpen() {
      throw new CompilerError({ reason: "missing", detail: "", missing })
    },
  })
  expect(await driver.probe()).toMatchObject({ missing, provides: [] })
  const error = await driver.open(latexProject(), options).catch((e) => e)
  expect((error as CompilerError).failure).toMatchObject({ missing })
})

test("cancel stops an export", async () => {
  const session = await createFakeDriver().open(latexProject(), options)
  await collect(session.compile({ revision: 0 }))
  const result = session.export("pdf").catch((e) => e)
  session.cancel()
  const error = (await result) as CompilerError
  expect(error.data.reason).toBe("cancelled")
  expect(error.failure).toBeNull()
  expect((await session.export("pdf")).revision).toBe(0)
})

test("jumps know the lines of each page", async () => {
  const session = await createFakeDriver().open(
    latexProject("a\n\\newpage\nb\nc"),
    options
  )
  await collect(session.compile({ revision: 0 }))
  const [box] = await session.sourceToPage!({ path: main, line: 4 })
  expect(box).toMatchObject({ page: 1, y: 86 })
  expect(await session.pageToSource!({ page: 1, x: 80, y: 90 })).toEqual({
    path: main,
    line: 4,
  })
})

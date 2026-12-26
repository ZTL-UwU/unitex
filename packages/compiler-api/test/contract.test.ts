import { describe, expect, test } from "vitest"

import { compilerDriverContract, type DriverHarness } from "../src/contract.ts"
import { createFakeDriver, type FakeDriverOptions } from "../src/fake.ts"
import type {
  CompileEvent,
  CompilerDriver,
  DrawnPage,
  Preview,
  Session,
} from "../src/index.ts"
import {
  latexProject,
  latexText,
  main,
  typstMain,
  typstProject,
  write,
} from "./samples.ts"

const latex: DriverHarness = {
  createDriver: async () => createFakeDriver(),
  project: latexProject(),
  broken: {
    changes: [write(`${latexText}\nfake-error: Oops`)],
    at: { path: main, line: 5 },
  },
  methods: ["sourceToPage", "pageToSource", "commands", "prepare"],
  visible: { path: main, line: 4 },
  command: "half",
}

const typst: DriverHarness = {
  createDriver: async () =>
    createFakeDriver({ language: "typst", without: ["commands"] }),
  project: typstProject(),
  broken: {
    changes: [write("Hello\n// fake-error: Oops", typstMain)],
    at: { path: typstMain, line: 2 },
  },
  methods: ["sourceToPage", "pageToSource", "prepare"],
  visible: { path: typstMain, line: 1 },
}

/** The LaTeX fake, set up differently. */
const variant = (
  options: FakeDriverOptions,
  harness: Partial<DriverHarness> = {}
): DriverHarness => ({
  ...latex,
  createDriver: async () => createFakeDriver(options),
  ...harness,
})

const bitmaps = variant(
  { preview: "bitmap-pages" },
  { methods: [...latex.methods, "drawPages"] }
)

/** Changes that a renderer merges, as typst.ts sends them. */
const vector = variant({
  *script(build) {
    for (const event of build.events()) {
      if (event.type === "preview" && event.output.kind === "svg-pages") {
        const { full } = event.output
        const data = new Uint8Array([build.number])
        yield { ...event, output: { kind: "typst-vector", full, data } }
      } else yield event
    }
  },
})

describe.each([
  ["SVG pages", latex],
  ["bitmap pages", bitmaps],
  ["drawn pages", variant({ preview: "drawn-pages" })],
  ["Typst vectors", vector],
  ["PDF", variant({ preview: "pdf" })],
  ["Typst", typst],
])("the fake driver with %s", (_, harness) => {
  for (const { name, run } of compilerDriverContract(harness)) test(name, run)
})

/** The names of the cases that a driver fails. */
async function failures(harness: DriverHarness): Promise<string[]> {
  const failed: string[] = []
  for (const { name, run } of compilerDriverContract(harness)) {
    await run().catch(() => failed.push(name))
  }
  return failed
}

/** The LaTeX fake with parts of its sessions replaced. */
function breaking(
  change: (session: Session) => Partial<Session>,
  options: FakeDriverOptions = {}
): DriverHarness {
  const createDriver = async (): Promise<CompilerDriver> => {
    const driver = createFakeDriver(options)
    return {
      ...driver,
      async open(project, buildOptions) {
        const session = await driver.open(project, buildOptions)
        const replaced = change(session)
        return new Proxy(session, {
          get(target, key: keyof Session) {
            if (key in replaced) return replaced[key]
            const value: unknown = target[key]
            return typeof value === "function" ? value.bind(target) : value
          },
        })
      },
    }
  }
  return { ...latex, createDriver }
}

/** Changes the events of every compile. */
const rewriting = (
  rewrite: (event: CompileEvent) => CompileEvent[],
  options?: FakeDriverOptions
) =>
  breaking(
    (session) => ({
      compile(request) {
        const events = session.compile(request)
        return (async function* () {
          for await (const event of events) yield* rewrite(event)
        })()
      },
    }),
    options
  )

/** Every case that needs a correct build, for drivers that never manage one. */
const everyBuild = expect.arrayContaining([
  "builds a project",
  "reports an error and recovers from it",
  "exports a PDF of the latest compile",
])

describe("broken drivers fail", () => {
  test("nothing, if nothing is broken", async () => {
    expect(await failures(breaking(() => ({})))).toEqual([])
  })

  test.each<[string, (event: CompileEvent) => CompileEvent[]]>([
    ["without a last event", (e) => (e.type === "done" ? [] : [e])],
    ["with events after the last", (e) => (e.type === "done" ? [e, e] : [e])],
    ["without diagnostics", (e) => (e.type === "diagnostics" ? [] : [e])],
    ["without a preview", (e) => (e.type === "preview" ? [] : [e])],
    [
      "with unknown keys",
      (e) => [e.type === "log" ? { ...e, extra: 1 } : e] as CompileEvent[],
    ],
    [
      "with its own revisions",
      (e) => ["revision" in e ? { ...e, revision: e.revision + 1 } : e],
    ],
    [
      "that skips a page",
      (e) =>
        e.type === "preview" && e.output.kind === "svg-pages"
          ? [{ ...e, output: { ...e.output, pages: [] } }]
          : [e],
    ],
    [
      "that sends its first preview as a change",
      (e) =>
        e.type === "preview" && e.output.kind === "svg-pages"
          ? [{ ...e, output: { ...e.output, full: false } }]
          : [e],
    ],
    [
      "that cannot be cloned",
      (e) => (e.type === "log" ? [{ ...e, text: (() => "") as never }] : [e]),
    ],
  ])("a stream %s", async (_, rewrite) => {
    expect(await failures(rewriting(rewrite))).toEqual(everyBuild)
  })

  type Drawn = Extract<Preview, { kind: "drawn-pages" }>
  const everyPart = (
    { pages, ...output }: Drawn,
    change: Partial<DrawnPage["parts"][number]>
  ): Drawn => ({
    ...output,
    pages: pages.map(({ parts, ...page }) => ({
      ...page,
      parts: parts.map((part) => ({ ...part, ...change })),
    })),
  })
  test.each<[string, (output: Drawn) => Drawn]>([
    ["without their fonts", (output) => ({ ...output, fonts: [] })],
    [
      "from a PDF that never came",
      (output) => ({
        ...output,
        pages: output.pages.map((page) => ({
          ...page,
          pdf: { page: 0, covered: [] },
        })),
      }),
    ],
    [
      "with lists that cannot be read",
      (output) => everyPart(output, { list: new Uint8Array(20) }),
    ],
    [
      "that hide lines they do not have",
      (output) => everyPart(output, { hidden: [1000] }),
    ],
    ["whose own list has rows", (output) => everyPart(output, { rows: [] })],
  ])("drawn pages %s", async (_, change) => {
    const harness = rewriting(
      (event) =>
        event.type === "preview" && event.output.kind === "drawn-pages"
          ? [{ ...event, output: change(event.output) }]
          : [event],
      { preview: "drawn-pages" }
    )
    expect(await failures(harness)).toEqual(everyBuild)
  })

  test("a driver that hides errors", async () => {
    const harness = rewriting((event) => [
      event.type === "done" ? { ...event, ok: true } : event,
    ])
    expect(await failures(harness)).toEqual([
      "reports an error and recovers from it",
      "builds the files as they were when compile was called",
      "exports a PDF of the latest compile",
    ])
  })

  test("a driver that reports paths of its sandbox", async () => {
    const harness = rewriting((event) => {
      if (event.type !== "diagnostics") return [event]
      const items = event.items.map((item) => ({
        ...item,
        file: { in: "toolchain" as const, name: "/work/main.tex" },
      }))
      return [{ ...event, items }]
    })
    expect(await failures(harness)).toEqual([
      "reports an error and recovers from it",
    ])
  })

  test("a driver that reads files only when events are read", async () => {
    const harness = breaking((session) => ({
      async *compile(request) {
        yield* session.compile(request)
      },
    }))
    expect(await failures(harness)).toEqual([
      "builds the files as they were when compile was called",
      "refuses a second compile during the first",
    ])
  })

  test("a driver that ignores cancel", async () => {
    let builds = 0
    const harness = breaking((session) => ({
      cancel() {},
      compile(request) {
        builds++
        return session.compile(request)
      },
      async close() {},
    }))
    // Ignoring cancel is allowed, since the build may have finished first.
    // Ignoring close is not.
    expect(await failures(harness)).toEqual([
      "closes during a compile, and only once",
    ])
    expect(builds).toBeGreaterThan(0)
  })

  test("a driver that is stuck after cancel", async () => {
    const harness = breaking((session) => {
      let stuck = false
      return {
        cancel() {
          stuck = true
          session.cancel()
        },
        compile(request) {
          if (stuck) throw new Error("stuck")
          return session.compile(request)
        },
      }
    })
    expect(await failures(harness)).toEqual([
      "stops when cancelled, and builds again",
      "goes on after it was stopped in the middle",
    ])
  })

  test("a driver that forgets pages it did not send", async () => {
    const harness = breaking((session) => {
      let wasStopped = false
      return {
        compile(request) {
          const isNext = wasStopped
          wasStopped = false
          const events = session.compile(request)
          return (async function* () {
            for await (const event of events) {
              wasStopped ||= event.type === "cancelled"
              if (isNext && event.type === "preview") {
                const output = { ...event.output, full: false, pages: [] }
                yield { ...event, output } as CompileEvent
              } else yield event
            }
          })()
        },
      }
    })
    expect(await failures(harness)).toEqual([
      "stops when cancelled, and builds again",
      "goes on after it was stopped in the middle",
    ])
  })

  test("a driver that refuses to compile while it prepares", async () => {
    const harness = breaking((session) => {
      let isPreparing = false
      return {
        async prepare() {
          isPreparing = true
          await Promise.resolve()
          isPreparing = false
        },
        compile(request) {
          if (isPreparing) throw new Error("busy")
          return session.compile(request)
        },
      }
    })
    expect(await failures(harness)).toEqual([
      "prepares for typing without a visible effect",
    ])
  })

  test("a driver that exports the newest files", async () => {
    const harness = breaking((session) => {
      let updates = 0
      return {
        update(changes) {
          updates++
          session.update(changes)
        },
        async export(format) {
          const result = await session.export(format)
          return { ...result, revision: result.revision + updates }
        },
      }
    })
    expect(await failures(harness)).toEqual([
      "exports a PDF of the latest compile",
    ])
  })

  test("a driver without the methods it claims", async () => {
    const harness = variant({ without: ["commands"] })
    expect(await failures(harness)).toEqual([
      "has the optional methods it claims",
      "lists the commands of the document",
    ])
  })

  test("a driver that draws an old version of a page", async () => {
    const { methods } = bitmaps
    const { createDriver } = breaking(
      (session) => ({
        async drawPages(pages, scale) {
          const images = await session.drawPages!(pages, scale)
          return images.map((image) => ({ ...image, version: 0 }))
        },
      }),
      { preview: "bitmap-pages" }
    )
    expect(await failures({ ...latex, createDriver, methods })).toEqual([
      "draws pages at another scale",
    ])
  })

  test("a driver that counts pages from 1", async () => {
    const harness = breaking((session) => ({
      async pageToSource(location) {
        return session.pageToSource!({ ...location, page: location.page - 1 })
      },
    }))
    expect(await failures(harness)).toEqual([
      "jumps from the source to a page and back",
    ])
  })
})

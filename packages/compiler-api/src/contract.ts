import {
  projectPath,
  type FileChange,
  type ProjectPath,
  type ProjectSnapshot,
} from "@unitex/project-model"
import type { ContractCase } from "@unitex/project-model/contract"
import { expect } from "vitest"

import {
  CompilerError,
  engineInfoSchema,
  exportResultSchema,
  type BuildOptions,
  type CompileRequest,
  type CompilerDriver,
  type OptionalSessionMethod,
  type Session,
} from "./driver.ts"
import { compileEventSchema, isLastEvent, type CompileEvent } from "./events.ts"
import type { SourceLocation } from "./location.ts"
import { fontKey, readDisplayList } from "./display-list/index.ts"
import type { PageImage, Preview } from "./preview.ts"
import { decodeMessage, encodeMessage } from "./wire.ts"

export type { ContractCase }

/** What a driver's test provides. See `ContractCase` for how to run it. */
export interface DriverHarness {
  /** Called for every case. May return the same driver each time. */
  createDriver(): Promise<CompilerDriver>
  /** Builds without errors and has at least two pages. */
  project: ProjectSnapshot
  options?: Partial<BuildOptions>
  /** Changes that give `project` an error, and where the driver reports it. */
  broken: { changes: FileChange[]; at: SourceLocation }
  /** The optional methods that sessions must have. They have no others. */
  methods: OptionalSessionMethod[]
  /** A line of `project` that shows on a page. For source jumps. */
  visible?: SourceLocation
  /** A command that `project` defines. For `commands`. */
  command?: string
}

/** The changes that undo `changes`. */
function undo(project: ProjectSnapshot, changes: FileChange[]): FileChange[] {
  return [...new Set(changes.map(({ path }) => path))].map((path) => {
    const file = project.files.find((file) => file.path === path)
    return file ? { type: "write", ...file } : { type: "delete", path }
  })
}

/** Follows the previews of one session as a viewer would. */
class Viewer {
  private kind: Preview["kind"] | null = null
  private readonly versions = new Map<number, number>()
  private pageCount = 0
  private resources = { fonts: new Set<string>(), images: new Set<string>() }
  private hasPdf = false

  /** `mustBeFull` holds until the first preview. */
  show(preview: Preview, mustBeFull: boolean) {
    expect(this.kind ?? preview.kind, "one kind per session").toBe(preview.kind)
    this.kind = preview.kind
    if (preview.kind === "pdf") {
      expect(startOf(preview.data)).toBe("%PDF-")
      return
    }
    if (mustBeFull) expect(preview.full, "first preview is full").toBe(true)
    if (preview.kind === "typst-vector") return

    if (preview.full) this.versions.clear()
    if (preview.kind === "drawn-pages") this.showDrawn(preview)
    const { pages, pageCount } = preview
    expect(new Set(pages.map(({ page }) => page)).size).toBe(pages.length)
    for (const page of pages) {
      expect(page.page, "page is within pageCount").toBeLessThan(pageCount)
      this.versions.set(page.page, page.version)
      if ("image" in page && page.image) {
        const { image } = page
        expect([image.page, image.version]).toEqual([page.page, page.version])
        image.bitmap.close()
      }
    }
    if (preview.complete) {
      this.pageCount = pageCount
      for (const page of this.versions.keys()) {
        if (page >= pageCount) this.versions.delete(page)
      }
      const known = [...this.versions.keys()].sort((a, b) => a - b)
      const all = Array.from({ length: pageCount }, (_, page) => page)
      expect(known, "a complete preview leaves no page unknown").toEqual(all)
    }
  }

  /** Everything that a page needs must be there when the page comes. */
  private showDrawn(preview: Extract<Preview, { kind: "drawn-pages" }>) {
    if (preview.full) this.resources = { fonts: new Set(), images: new Set() }
    const { fonts, images } = this.resources
    for (const { key } of preview.fonts) fonts.add(key)
    for (const { id } of preview.images) images.add(id)
    if (preview.pdf) expect(startOf(preview.pdf)).toBe("%PDF-")
    this.hasPdf = preview.pdf !== undefined || (this.hasPdf && !preview.full)
    for (const { pdf, parts } of preview.pages) {
      if (pdf) expect(this.hasPdf, "the PDF was sent").toBe(true)
      for (const part of parts) {
        const list = readDisplayList(part.list)
        const lines = [...part.hidden, ...(part.rows ?? []).map((r) => r.line)]
        for (const line of lines) expect(line).toBeLessThan(list.lines.length)
        expect(list.isPage).toBe(part.rows === null)
        for (const font of list.fonts.values()) {
          expect(fonts, "the font was sent").toContain(fontKey(font))
        }
        for (const { id } of part.images) {
          expect(images, "the image was sent").toContain(id)
        }
        const items = [list, ...list.lines].flatMap((part) =>
          "other" in part ? part.other : part.items
        )
        for (const item of items) {
          if (item.type !== "image") continue
          const known = part.images.map(({ index }) => index)
          expect(known, "says which image it is").toContain(item.index)
        }
      }
    }
  }

  get pages() {
    return this.pageCount
  }

  check(images: PageImage[]) {
    for (const image of images) {
      expect(image.version).toBe(this.versions.get(image.page))
      expect(image.bitmap.width).toBeGreaterThan(0)
      image.bitmap.close()
    }
  }
}

const startOf = (bytes: Uint8Array) =>
  String.fromCharCode(...bytes.subarray(0, 5))

const hasError = (event: CompileEvent | undefined) =>
  event?.type === "diagnostics" &&
  event.items.some(({ severity }) => severity === "error")

/** A session together with what every compile in it must respect. */
class Checked {
  readonly session: Session
  private readonly viewer = new Viewer()
  private readonly paths: Set<ProjectPath>
  private hasPreview = false

  constructor(session: Session, project: ProjectSnapshot) {
    this.session = session
    this.paths = new Set(project.files.map(({ path }) => path))
  }

  update(changes: FileChange[]) {
    for (const { type, path } of changes) {
      if (type === "write") this.paths.add(path)
      else this.paths.delete(path)
    }
    this.session.update(changes)
  }

  compile(request: CompileRequest, onEvent?: (event: CompileEvent) => void) {
    return this.read(this.session.compile(request), request, onEvent)
  }

  /** Reads all events and checks the rules in `CompileEvent`. */
  async read(
    stream: AsyncIterable<CompileEvent>,
    request: CompileRequest,
    onEvent?: (event: CompileEvent) => void
  ): Promise<CompileEvent[]> {
    const events: CompileEvent[] = []
    let mustBeFull = !this.hasPreview || request.fullPreview === true

    for await (const event of stream) {
      expect(events.some(isLastEvent), "nothing after the last event").toBe(
        false
      )
      // Finds unknown keys too, because the schema drops them.
      expect(compileEventSchema.parse(event)).toEqual(event)
      if (event.type !== "preview" || event.output.kind !== "bitmap-pages") {
        expect(structuredClone(event)).toEqual(event)
        expect(decodeMessage(encodeMessage(event))).toEqual(event)
      }
      if ("revision" in event) expect(event.revision).toBe(request.revision)
      if (event.type === "preview") {
        this.viewer.show(event.output, mustBeFull)
        mustBeFull = false
        this.hasPreview = true
      }
      if (event.type === "diagnostics") {
        for (const { file, range } of event.items) {
          if (file?.in === "project") {
            expect(this.paths, "names a file of the project").toContain(
              file.path
            )
          }
          if (!file) expect(range).toBeNull()
        }
      }
      events.push(event)
      onEvent?.(event)
    }

    const last = events.at(-1)
    expect(last && isLastEvent(last), "ends with a last event").toBe(true)
    if (last?.type === "done") {
      const lists = events.filter(({ type }) => type === "diagnostics")
      expect(lists.length, "sends diagnostics").toBeGreaterThan(0)
      expect(hasError(lists.at(-1)), "ok means no errors").toBe(!last.ok)
      const previews = events.flatMap((event) =>
        event.type === "preview" ? [event.output] : []
      )
      if (last.ok) expect(previews.length).toBeGreaterThan(0)
      const latest = previews.at(-1)
      if (latest && "complete" in latest) expect(latest.complete).toBe(true)
    }
    return events
  }

  get pages() {
    return this.viewer.pages
  }

  checkImages(images: PageImage[]) {
    this.viewer.check(images)
  }
}

async function expectUsageError(action: () => Promise<unknown>) {
  const error: unknown = await action().then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(CompilerError)
  expect((error as CompilerError).data.reason).toBe("usage")
}

/** Starts a compile whose events no one means to read. */
async function firstEvent(session: Session, revision: number) {
  return session.compile({ revision })[Symbol.asyncIterator]().next()
}

/** The behaviour every driver has, whatever its engine. */
export function compilerDriverContract(harness: DriverHarness): ContractCase[] {
  const { project, broken, methods } = harness
  const fix = undo(project, broken.changes)
  const options: BuildOptions = {
    shellEscape: false,
    clean: true,
    timeoutMs: 60_000,
    ...harness.options,
  }

  const cases: ContractCase[] = []
  const add = (
    name: string,
    check: (checked: Checked, driver: CompilerDriver) => Promise<void>
  ) =>
    cases.push({
      name,
      async run() {
        const driver = await harness.createDriver()
        const session = await driver.open(project, options)
        try {
          await check(new Checked(session, project), driver)
        } finally {
          await session.close()
        }
      },
    })

  add("says what it can build", async (_, driver) => {
    const info = await driver.probe()
    expect(engineInfoSchema.parse(info)).toEqual(info)
    expect(structuredClone(info)).toEqual(info)
    expect(info.missing).toEqual([])
    expect(driver.language).toBe(project.requirement.language)
    for (const { language } of info.provides) {
      expect(language).toBe(driver.language)
    }
  })

  add("builds a project", async (checked) => {
    const events = await checked.compile({ revision: 0 })
    expect(events.at(-1)).toEqual({ type: "done", revision: 0, ok: true })
  })

  add("reports an error and recovers from it", async (checked) => {
    await checked.compile({ revision: 0 })
    checked.update(broken.changes)
    const events = await checked.compile({ revision: 1 })
    expect(events.at(-1)).toEqual({ type: "done", revision: 1, ok: false })
    const items = events
      .filter((event) => event.type === "diagnostics")
      .at(-1)!.items
    expect(items).toContainEqual(
      expect.objectContaining({
        severity: "error",
        file: { in: "project", path: broken.at.path },
        range: expect.objectContaining({ line: broken.at.line }),
      })
    )
    checked.update(fix)
    const after = await checked.compile({ revision: 2 })
    expect(after.at(-1)).toEqual({ type: "done", revision: 2, ok: true })
  })

  add("builds the files as they were when compile was called", async (c) => {
    const request = { revision: 0 }
    const stream = c.session.compile(request)
    c.update(broken.changes)
    const events = await c.read(stream, request)
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
    const later = await c.compile({ revision: 1 })
    expect(later.at(-1)).toMatchObject({ type: "done", ok: false })
  })

  add("repeats the owner's revision, whatever it is", async (checked) => {
    await checked.compile({ revision: 41 })
    await checked.compile({ revision: 41 })
    await checked.compile({ revision: 1000 })
  })

  add("sends a full preview when asked", async (checked) => {
    await checked.compile({ revision: 0 })
    const events = await checked.compile({ revision: 0, fullPreview: true })
    expect(events.some(({ type }) => type === "preview")).toBe(true)
  })

  add("finishes every page when given a viewport", async (checked) => {
    const viewport = { first: 0, last: 0 }
    const events = await checked.compile({ revision: 0, viewport, scale: 2 })
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
  })

  add("refuses a second compile during the first", async (checked) => {
    const request = { revision: 0 }
    const stream = checked.session.compile(request)
    await expectUsageError(() => firstEvent(checked.session, 0))
    await expectUsageError(() => checked.session.export("pdf"))
    const events = await checked.read(stream, request)
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
  })

  add("stops when cancelled, and builds again", async (checked) => {
    checked.session.cancel()
    const early = { revision: 0 }
    const stream = checked.session.compile(early)
    checked.session.cancel()
    const stopped = [
      await checked.read(stream, early),
      await checked.compile({ revision: 0 }, () => checked.session.cancel()),
    ]
    for (const events of stopped) {
      // It may have finished before the cancel arrived.
      expect(events.at(-1)!.type).toMatch(/^(cancelled|done)$/)
    }
    const events = await checked.compile({ revision: 1 })
    expect(events.at(-1)).toEqual({ type: "done", revision: 1, ok: true })
  })

  add("goes on after it was stopped in the middle", async (checked) => {
    // What the scheduler does while someone types. `checked` applies every
    // preview, and at the end no page may be missing.
    const viewport = { first: 0, last: 0 }
    for (const [i, changes] of [broken.changes, fix].entries()) {
      await checked.compile({ revision: i, viewport }, ({ type }) => {
        if (type === "preview") checked.session.cancel()
      })
      checked.update(changes)
    }
    const events = await checked.compile({ revision: 2, viewport })
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
  })

  add("exports a PDF of the latest compile", async (checked) => {
    await expectUsageError(() => checked.session.export("pdf"))
    await checked.compile({ revision: 3 })
    checked.update(broken.changes)
    const result = await checked.session.export("pdf")
    expect(exportResultSchema.parse(result)).toEqual(result)
    expect(result.revision).toBe(3)
    expect(startOf(result.data!)).toBe("%PDF-")
    expect(result.diagnostics.some((d) => d.severity === "error")).toBe(false)

    await checked.compile({ revision: 4 })
    const failed = await checked.session.export("pdf")
    expect(failed.revision).toBe(4)
    expect(failed.diagnostics.some((d) => d.severity === "error")).toBe(true)
  })

  add("closes during a compile, and only once", async (checked, driver) => {
    const request = { revision: 0 }
    const stream = checked.session.compile(request)
    const [events] = await Promise.all([
      checked.read(stream, request),
      checked.session.close(),
    ])
    expect(events.at(-1)!.type).toMatch(/^(cancelled|done)$/)
    await checked.session.close()
    await expectUsageError(() => firstEvent(checked.session, 1))
    await expectUsageError(() => checked.session.export("pdf"))

    const next = await driver.open(project, options)
    try {
      const again = await new Checked(next, project).compile({ revision: 0 })
      expect(again.at(-1)).toMatchObject({ type: "done", ok: true })
    } finally {
      await next.close()
    }
  })

  add("has the optional methods it claims", async ({ session }) => {
    const all: OptionalSessionMethod[] = [
      "sourceToPage",
      "pageToSource",
      "commands",
      "drawPages",
      "prepare",
    ]
    const present = all.filter((method) => session[method] !== undefined)
    expect(present.sort()).toEqual([...methods].sort())
  })

  if (methods.includes("sourceToPage")) {
    add("jumps from the source to a page and back", async (checked) => {
      const { session } = checked
      const location = harness.visible
      if (!location) throw new Error("The harness needs `visible`")
      await checked.compile({ revision: 0 })
      const [box] = await session.sourceToPage!(location)
      expect(box).toBeDefined()
      const elsewhere = { path: projectPath("no-such-file.tex"), line: 1 }
      expect(await session.sourceToPage!(elsewhere)).toEqual([])
      if (!session.pageToSource) return
      const { page, x, y, width, height } = box!
      const middle = { page, x: x + width / 2, y: y + height / 2 }
      expect(await session.pageToSource(middle)).toMatchObject({
        path: location.path,
        line: location.line,
      })
      expect(await session.pageToSource({ page: 1e6, x: 0, y: 0 })).toBeNull()
    })
  }

  if (methods.includes("commands")) {
    add("lists the commands of the document", async (checked) => {
      if (!harness.command) throw new Error("The harness needs `command`")
      await checked.compile({ revision: 0 })
      const commands = await checked.session.commands!()
      expect(commands.map(({ name }) => name)).toContain(harness.command)
    })
  }

  if (methods.includes("drawPages")) {
    add("draws pages at another scale", async (checked) => {
      await checked.compile({ revision: 0, viewport: { first: 0, last: 0 } })
      const last = checked.pages - 1
      const images = await checked.session.drawPages!([0, last, 1e6], 3)
      expect(images.map(({ page }) => page).sort()).toEqual([0, last])
      for (const { scale } of images) expect(scale).toBe(3)
      checked.checkImages(images)
    })
  }

  if (methods.includes("prepare")) {
    add("prepares for typing without a visible effect", async (checked) => {
      const { session } = checked
      const location = harness.visible
      if (!location) throw new Error("The harness needs `visible`")
      const elsewhere = { path: projectPath("no-such-file.tex"), line: 1e6 }
      await checked.compile({ revision: 0 })
      await session.prepare!(location)
      await session.prepare!(elsewhere)
      const during = session.prepare!(location)
      const request = { revision: 1 }
      const events = await checked.read(session.compile(request), request)
      await during
      expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
    })
  }

  return cases
}

// Neither DOM nor Node types here. Both provide this.
declare function structuredClone<T>(value: T): T

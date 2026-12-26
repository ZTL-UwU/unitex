import type {
  Bytes,
  FileChange,
  FileContent,
  ProjectPath,
  ProjectSnapshot,
  Requirement,
} from "@unitex/project-model"

import type { Diagnostic } from "./diagnostics.ts"
import {
  CompilerError,
  type BuildOptions,
  type CommandInfo,
  type CompileRequest,
  type CompilerDriver,
  type EngineInfo,
  type ExportResult,
  type OptionalSessionMethod,
  type Session,
} from "./driver.ts"
import { isLastEvent, type CompileEvent, type Failure } from "./events.ts"
import type { PageBox, PageLocation, SourceLocation } from "./location.ts"
import { fontKey, type ListFont, spPerPoint } from "./display-list/format.ts"
import { fontOf } from "./display-list/outlines.ts"
import { writeDisplayList } from "./display-list/write.ts"
import type {
  BitmapPage,
  DrawnFont,
  DrawnPage,
  PageImage,
  Preview,
  SvgPage,
} from "./preview.ts"

/**
 * A driver without an engine, for tests and for working on the interface.
 *
 * It has no timers and no randomness: the same calls give the same events.
 * Unless a script says otherwise, it reads the project like this:
 *
 * - `\newpage`, `\clearpage` and `#pagebreak()` in the main file start a page.
 *   A page is A4 and shows its source, one line under the other.
 * - `fake-error: text` and `fake-warning: text`, in any text file, become
 *   diagnostics at that line. After an error, LaTeX still shows its pages and
 *   Typst shows none, as the real engines do.
 * - `fake-crash: text`, and the same with `timeout`, `memory` and `missing`,
 *   make the build fail.
 * - `fake-incomplete` makes the preview say that it lacks something.
 */
export interface FakeDriverOptions {
  id?: string
  language?: "latex" | "typst"
  /** What `probe` answers. The rest is filled in. */
  info?: Partial<EngineInfo>
  /** The kind of preview. For `typst-vector`, write a script. */
  preview?: "svg-pages" | "bitmap-pages" | "drawn-pages" | "pdf"
  /**
   * Optional methods that its sessions do not have. `drawPages` is only there
   * with `bitmap-pages` in any case.
   */
  without?: OptionalSessionMethod[]
  /** Runs in `open`, which rejects if this does. Throw a `CompilerError`. */
  onOpen?: () => void | Promise<void>
  /**
   * Replaces the events of every compile. For a slow build, write an
   * `async function*` that awaits a promise of the test. `cancel` works
   * meanwhile: the fake adds `cancelled` and stops reading the script.
   */
  script?: (build: FakeBuild) => FakeScript
}

export type FakeScript = Iterable<CompileEvent> | AsyncIterable<CompileEvent>

/** What a script knows about the compile it plays. */
export interface FakeBuild {
  /** Counts the driver's compiles from 1, across its sessions. */
  readonly number: number
  readonly revision: number
  readonly request: CompileRequest
  readonly requirement: Requirement
  /** The files as they were when `compile` was called. */
  readonly files: ReadonlyMap<ProjectPath, FileContent>
  /** The events there would be without a script. Use it with `yield*`. */
  events(): Iterable<CompileEvent>
}

/** One call that the fake received. Sessions count from 1. */
export type FakeCall =
  | { call: "open"; session: number; options: BuildOptions }
  | { call: "compile"; session: number; request: CompileRequest }
  | { call: "update"; session: number; changes: FileChange[] }
  | { call: "prepare"; session: number; location: SourceLocation }
  | { call: "cancel" | "export" | "close"; session: number }

export interface FakeDriver extends CompilerDriver {
  /** Everything the driver and its sessions were asked to do, in order. */
  readonly calls: readonly FakeCall[]
}

export function createFakeDriver(options: FakeDriverOptions = {}): FakeDriver {
  const { id = "fake", language = "latex" } = options
  const calls: FakeCall[] = []
  let sessions = 0
  let builds = 0

  const info: EngineInfo = {
    name: "Fake",
    version: "1.0",
    provides:
      language === "latex"
        ? [
            { language, engine: "pdflatex", texlive: "2026" },
            { language, engine: "xelatex", texlive: "2026" },
          ]
        : [{ language, version: "0.14.2" }],
    incremental: true,
    missing: [],
    ...options.info,
  }

  return {
    id,
    language,
    calls,
    async probe() {
      return structuredClone(info)
    },
    async open(project, buildOptions) {
      const session = ++sessions
      calls.push({ call: "open", session, options: buildOptions })
      await options.onOpen?.()
      const opened: Session = new FakeSession(
        project,
        options,
        (call) => calls.push({ session, ...call }),
        () => ++builds
      )
      const without = [...(options.without ?? [])]
      if (options.preview !== "bitmap-pages") without.push("drawPages")
      for (const method of without) {
        // Hides the method of the class, so the session does not have it.
        Object.defineProperty(opened, method, { value: undefined })
      }
      return opened
    },
  }
}

type CallWithoutSession =
  | { call: "compile"; request: CompileRequest }
  | { call: "update"; changes: FileChange[] }
  | { call: "prepare"; location: SourceLocation }
  | { call: "cancel" | "export" | "close" }

type Line = { text: string; number: number }
type Running = {
  cancelled: Promise<"cancelled">
  isCancelled: boolean
  cancel(): void
}

const pageWidth = 595
const pageHeight = 842
const margin = 72
const lineHeight = 14

class FakeSession implements Session {
  private readonly requirement: Requirement
  private readonly files = new Map<ProjectPath, FileContent>()
  private readonly options: FakeDriverOptions
  private readonly record: (call: CallWithoutSession) => void
  private readonly nextBuild: () => number

  private running: Running | null = null
  /** Set once only `close` works. */
  private ended: "failed" | "closed" | null = null
  private latest: {
    revision: number
    files: Map<ProjectPath, FileContent>
  } | null = null

  /** The pages last sent, to find those that changed. */
  private shown: { source: string; version: number }[] = []
  private hasShown = false
  private lastVersion = 0

  constructor(
    project: ProjectSnapshot,
    options: FakeDriverOptions,
    record: (call: CallWithoutSession) => void,
    nextBuild: () => number
  ) {
    this.requirement = project.requirement
    for (const { path, content } of project.files) this.files.set(path, content)
    this.options = options
    this.record = record
    this.nextBuild = nextBuild
  }

  update(changes: FileChange[]) {
    this.record({ call: "update", changes })
    this.checkUsable()
    for (const change of changes) {
      if (change.type === "write") this.files.set(change.path, change.content)
      else this.files.delete(change.path)
    }
  }

  compile(request: CompileRequest): AsyncIterable<CompileEvent> {
    this.record({ call: "compile", request })
    const running = this.start()
    const files = new Map(this.files)
    this.latest = { revision: request.revision, files }

    const build: FakeBuild = {
      number: this.nextBuild(),
      revision: request.revision,
      request,
      requirement: this.requirement,
      files,
      events: () => this.defaultEvents(build),
    }
    const script = this.options.script?.(build) ?? build.events()
    return this.play(script, request.revision, running)
  }

  private async *play(
    script: FakeScript,
    revision: number,
    running: Running
  ): AsyncGenerator<CompileEvent> {
    const steps = iterate(script)
    try {
      for (;;) {
        const step = running.isCancelled
          ? "cancelled"
          : await Promise.race([running.cancelled, steps.next()])
        if (step === "cancelled") {
          // The script may have made a preview that no one got.
          this.hasShown = false
          void Promise.resolve(steps.return?.()).catch(() => {})
          this.finish(running)
          yield { type: "cancelled", revision }
          return
        }
        if (step.done) throw new Error("The fake's script has no last event")
        if (isLastEvent(step.value)) {
          this.finish(running)
          if (step.value.type === "failed") this.ended ??= "failed"
          yield step.value
          return
        }
        yield step.value
      }
    } finally {
      this.finish(running)
    }
  }

  async export(): Promise<ExportResult> {
    this.record({ call: "export" })
    this.checkUsable()
    if (!this.latest) throw usage("Nothing was compiled yet")
    const running = this.start()
    const { revision, files } = this.latest
    // Gives `cancel` a moment to happen, as with a real engine.
    await Promise.resolve()
    this.finish(running)
    if (running.isCancelled) {
      throw new CompilerError({ reason: "cancelled", detail: "Export stopped" })
    }
    const { diagnostics, pages } = this.read(files)
    return {
      revision,
      data: pages ? fakePdf(pages.length) : null,
      diagnostics,
    }
  }

  cancel() {
    this.record({ call: "cancel" })
    this.running?.cancel()
  }

  async close() {
    this.record({ call: "close" })
    this.ended = "closed"
    this.running?.cancel()
  }

  async sourceToPage({ path, line }: SourceLocation): Promise<PageBox[]> {
    this.checkUsable()
    if (path !== this.requirement.main) return []
    return this.latestPages().flatMap((lines, page) =>
      lines.flatMap(({ number }, i) =>
        number === line
          ? [
              {
                page,
                x: margin,
                y: margin + i * lineHeight,
                width: pageWidth - 2 * margin,
                height: lineHeight,
              },
            ]
          : []
      )
    )
  }

  async pageToSource({
    page,
    y,
  }: PageLocation): Promise<SourceLocation | null> {
    this.checkUsable()
    const line =
      this.latestPages()[page]?.[Math.floor((y - margin) / lineHeight)]
    return line ? { path: this.requirement.main, line: line.number } : null
  }

  async commands(): Promise<CommandInfo[]> {
    this.checkUsable()
    const pattern = /\\newcommand\{?\\(\w+)\}?(?:\[(\d)\])?(\[)?/g
    return [...(this.latest?.files.values() ?? [])].flatMap((content) =>
      content.kind === "text"
        ? Array.from(content.text.matchAll(pattern), (match) => ({
            name: match[1]!,
            args: Number(match[2] ?? 0),
            optionalFirst: match[3] !== undefined,
          }))
        : []
    )
  }

  async drawPages(pages: number[], scale: number): Promise<PageImage[]> {
    this.checkUsable()
    return pages.flatMap((page) => {
      const shown = this.shown[page]
      return shown ? [fakeImage(page, shown.version, scale)] : []
    })
  }

  async prepare(location: SourceLocation): Promise<void> {
    this.record({ call: "prepare", location })
    this.checkUsable()
  }

  private checkUsable() {
    if (this.ended) throw usage(`The session has ${this.ended}`)
  }

  private start(): Running {
    this.checkUsable()
    if (this.running) throw usage("Another compile or export is running")
    let resolve!: (value: "cancelled") => void
    const running: Running = {
      cancelled: new Promise((resolver) => (resolve = resolver)),
      isCancelled: false,
      cancel() {
        running.isCancelled = true
        resolve("cancelled")
      },
    }
    return (this.running = running)
  }

  private finish(running: Running) {
    if (this.running === running) this.running = null
  }

  private latestPages(): Line[][] {
    return this.latest ? this.pagesOf(this.latest.files) : []
  }

  private pagesOf(files: ReadonlyMap<ProjectPath, FileContent>): Line[][] {
    const main = files.get(this.requirement.main)
    const pages: Line[][] = [[]]
    if (main?.kind !== "text") return pages
    main.text.split("\n").forEach((text, i) => {
      if (/\\(newpage|clearpage)\b|#pagebreak\(\)/.test(text)) pages.push([])
      else pages.at(-1)!.push({ text, number: i + 1 })
    })
    return pages
  }

  /** Finds the `fake-…` markers. `pages` is null if there is no output. */
  private read(files: ReadonlyMap<ProjectPath, FileContent>) {
    const diagnostics: Diagnostic[] = []
    let failure: Failure | null = null
    const marker =
      /\bfake-(error|warning|crash|timeout|memory|missing): *(.*?) *$/

    for (const [path, content] of files) {
      if (content.kind !== "text") continue
      content.text.split("\n").forEach((text, i) => {
        const match = marker.exec(text)
        if (!match) return
        const kind = match[1] as Diagnostic["severity"] | Failure["reason"]
        const message = match[2] || kind
        if (kind === "error" || kind === "warning") {
          diagnostics.push({
            severity: kind,
            message,
            file: { in: "project", path },
            range: { line: i + 1, column: match.index + 1 },
            hints: [],
          })
        } else if (kind === "missing") {
          failure ??= {
            reason: kind,
            detail: message,
            missing: [{ kind: "toolchain", name: message }],
          }
        } else if (kind !== "info") {
          failure ??= { reason: kind, detail: message }
        }
      })
    }

    const hasError = diagnostics.some(({ severity }) => severity === "error")
    const noOutput = hasError && this.requirement.language === "typst"
    return {
      diagnostics,
      failure: failure as Failure | null,
      ok: !hasError,
      pages: noOutput ? null : this.pagesOf(files),
    }
  }

  private *defaultEvents(build: FakeBuild): Generator<CompileEvent> {
    const { revision, request } = build
    const { diagnostics, failure, ok, pages } = this.read(build.files)

    yield { type: "progress", stage: "running" }
    yield {
      type: "log",
      text: `Build ${build.number}: ${this.requirement.main}\n`,
    }
    if (failure) {
      yield { type: "failed", revision, ...failure }
      return
    }
    yield { type: "diagnostics", items: diagnostics }
    if (pages) {
      for (const output of this.previews(pages, request)) {
        yield { type: "preview", revision, output }
      }
    }
    yield { type: "done", revision, ok }
  }

  /** One preview, or two if there are pages outside the viewport. */
  private *previews(
    pages: Line[][],
    request: CompileRequest
  ): Generator<Preview> {
    const kind = this.options.preview ?? "svg-pages"
    if (kind === "pdf") {
      yield { kind, data: fakePdf(pages.length) }
      return
    }

    const full = !this.hasShown || request.fullPreview === true
    const sources = pages.map((lines) =>
      lines.map(({ text }) => text).join("\n")
    )
    const incomplete = sources.some((source) =>
      source.includes("fake-incomplete")
    )
    const changed = sources.flatMap((source, page) =>
      full || this.shown[page]?.source !== source ? [page] : []
    )
    const { first, last } = request.viewport ?? { first: 0, last: Infinity }
    const isVisible = (page: number) => page >= first && page <= last
    const visible = changed.filter(isVisible)
    const rest = changed.filter((page) => !isVisible(page))
    const batches = rest.length > 0 ? [visible, rest] : [visible]

    for (const [i, batch] of batches.entries()) {
      const complete = i === batches.length - 1
      if (complete)
        this.shown.length = Math.min(this.shown.length, pages.length)
      for (const page of batch) {
        const before = this.shown[page]
        if (before?.source === sources[page]) continue
        const version = ++this.lastVersion
        this.shown[page] = { source: sources[page]!, version }
      }
      this.hasShown = true

      const shared = {
        full: full && i === 0,
        complete,
        pageCount: pages.length,
        incomplete,
      }
      const shape = (page: number) => ({
        page,
        version: this.shown[page]!.version,
        width: pageWidth,
        height: pageHeight,
        links: [],
        destinations: [],
      })
      if (kind === "svg-pages") {
        const toPage = (page: number): SvgPage => ({
          ...shape(page),
          svg: fakeSvg(sources[page]!),
        })
        yield { kind, ...shared, pages: batch.map(toPage) }
      } else if (kind === "drawn-pages") {
        const toPage = (page: number): DrawnPage => ({
          ...shape(page),
          pdf: null,
          parts: [
            {
              list: fakeList(pages[page]!),
              rows: null,
              hidden: [],
              images: [],
            },
          ],
        })
        const fonts = shared.full ? [fakeFont()] : []
        const pagesToSend = batch.map(toPage)
        yield { kind, ...shared, fonts, images: [], pages: pagesToSend }
      } else {
        const scale = request.scale ?? 1
        const toPage = (page: number): BitmapPage => ({
          ...shape(page),
          image: isVisible(page)
            ? fakeImage(page, this.shown[page]!.version, scale)
            : null,
        })
        yield { kind, ...shared, pages: batch.map(toPage) }
      }
    }
  }
}

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })

function iterate(script: FakeScript) {
  return Symbol.asyncIterator in script
    ? script[Symbol.asyncIterator]()
    : script[Symbol.iterator]()
}

function fakeSvg(source: string): string {
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  const lines = source
    .split("\n")
    .map(
      (line, i) =>
        `<text x="${margin}" y="${margin + (i + 1) * lineHeight - 4}">${escape(line)}</text>`
    )
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pageWidth}" height="${pageHeight}" ` +
    `viewBox="0 0 ${pageWidth} ${pageHeight}" font-family="monospace" font-size="10">` +
    `<rect width="100%" height="100%" fill="#fff"/>${lines.join("")}</svg>`
  )
}

const listFont: ListFont = {
  size: 10 * spPerPoint,
  subfont: 0,
  slant: 0,
  extend: 1000,
  squeeze: 1000,
  filename: "",
  name: "fake",
}

/** Every character is a block, so that a line shows where its words are. */
function fakeFont(): DrawnFont {
  const text: Record<string, string> = {}
  const blocks = Array.from({ length: 127 }, (_, character) => {
    if (character <= 0x20) return []
    text[character + 1] = String.fromCharCode(character)
    return [
      [60, 0],
      [540, 0, 540, 0],
      [540, 500, 540, 500],
      [60, 500, 60, 500],
    ]
  })
  return { key: fontKey(listFont), ...fontOf(blocks, text)! }
}

/** Each line of the source is a line on the page, from a unit of its own. */
function fakeList(lines: Line[]): Bytes {
  const advance = 6
  const points = (value: number) => Math.round(value * spPerPoint)
  return writeDisplayList({
    width: points(pageWidth),
    height: points(pageHeight),
    isPage: true,
    fonts: new Map([[1, { ...listFont, size: Math.round(listFont.size) }]]),
    images: new Map(),
    flags: [],
    other: [],
    lines: lines.map(({ text, number }, i) => {
      const baseline = points(margin + (i + 1) * lineHeight - 4)
      const glyphs = Array.from(text).flatMap((character, j) => {
        const code = character.codePointAt(0)!
        return code > 0x20 && code < 0x7f
          ? [code, -1, points(margin + j * advance), points(advance)]
          : []
      })
      return {
        x: points(margin),
        baseline,
        width: points(pageWidth - 2 * margin),
        height: points(lineHeight - 4),
        depth: points(4),
        unit: number,
        row: 1,
        items: [
          {
            type: "glyphs",
            font: 1,
            baseline,
            expansion: 0,
            glyphs: Int32Array.from(glyphs),
          },
        ],
      }
    }),
  })
}

/** Has the size of a real bitmap and nothing in it, so it cannot be drawn. */
function fakeImage(page: number, version: number, scale: number): PageImage {
  const bitmap = {
    width: Math.round(pageWidth * scale),
    height: Math.round(pageHeight * scale),
    close() {},
  }
  return { page, version, scale, bitmap }
}

/** A valid PDF with empty A4 pages. */
export function fakePdf(pageCount: number): Bytes {
  const kids = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`)
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pageCount} /Kids [${kids.join(" ")}] >>`,
    ...kids.map(
      () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] >>`
    ),
  ]
  let text = "%PDF-1.4\n"
  const offsets = objects.map((object, i) => {
    const offset = text.length
    text += `${i + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, "0")} 00000 n \n`
  })
  const start = text.length
  text +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${start}\n%%EOF\n`
  return Uint8Array.from(text, (character) => character.charCodeAt(0))
}

// Neither DOM nor Node types here. Both provide this.
declare function structuredClone<T>(value: T): T

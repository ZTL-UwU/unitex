/**
 * Runs the real Texyon driver for e2e/texyon, which calls what is in
 * `texyonTest` below. Not part of what users get.
 */
import "./expect.ts"
import type {
  BitmapPage,
  BuildOptions,
  CompileEvent,
  CompileRequest,
  Session,
} from "@unitex/compiler-api"
import { compilerDriverContract } from "@unitex/compiler-api/contract"
import {
  hashContent,
  projectPath,
  type FileChange,
  type ProjectSnapshot,
} from "@unitex/project-model"

import { loadTexyon as loader } from "../../load-texyon.ts"
if (!loader) throw new Error("Texyon is disabled in this build")
const loadTexyon = loader

/** Text, or a binary file as base64. */
export type TestFiles = Record<string, string | { base64: string }>

export interface TestBuild {
  /** The types of the events, in order. */
  events: string[]
  last: CompileEvent
  items: Extract<CompileEvent, { type: "diagnostics" }>["items"]
  /** Milliseconds until the first preview, and until the last event. */
  firstPreviewMs: number
  totalMs: number
}

const packages = "/texyon/packages.ttb"
const options: BuildOptions = {
  shellEscape: false,
  clean: false,
  timeoutMs: 60_000,
}

const changesOf = (files: TestFiles): Promise<FileChange[]> =>
  Promise.all(
    Object.entries(files).map(async ([path, file]): Promise<FileChange> => {
      if (typeof file === "string") {
        const content = { kind: "text", text: file } as const
        return { type: "write", path: projectPath(path), content }
      }
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))
      const hash = await hashContent(bytes)
      const content = { kind: "binary", hash, bytes } as const
      return { type: "write", path: projectPath(path), content }
    })
  )

async function snapshot(
  files: TestFiles,
  main = "main.tex"
): Promise<ProjectSnapshot> {
  const changes = await changesOf(files)
  return {
    requirement: {
      language: "latex",
      engine: "xelatex",
      texlive: "2026",
      main: projectPath(main),
    },
    files: changes.flatMap((change) =>
      change.type === "write"
        ? [{ path: change.path, content: change.content }]
        : []
    ),
  }
}

/** One session, with a viewer that keeps what the previews say. */
class TestSession {
  readonly #session: Session
  readonly #pages: BitmapPage[] = []
  #revision = 0
  #incomplete = false

  constructor(session: Session) {
    this.#session = session
  }

  async update(files: TestFiles, removed: string[] = []) {
    const changes = await changesOf(files)
    for (const path of removed) {
      changes.push({ type: "delete", path: projectPath(path) })
    }
    this.#session.update(changes)
    this.#revision++
  }

  async compile(
    request: Omit<CompileRequest, "revision"> & {
      onPreview?: () => void
    } = {}
  ): Promise<TestBuild> {
    const { onPreview, ...rest } = request
    const start = performance.now()
    let firstPreviewMs = 0
    const events: CompileEvent[] = []
    const revision = this.#revision
    for await (const event of this.#session.compile({ revision, ...rest })) {
      events.push(event)
      if (event.type !== "preview" || event.output.kind !== "bitmap-pages") {
        continue
      }
      firstPreviewMs ||= performance.now() - start
      const { pages, pageCount, complete, incomplete } = event.output
      for (const page of pages) {
        this.#pages[page.page]?.image?.bitmap.close()
        this.#pages[page.page] = page
      }
      if (complete) this.#pages.length = pageCount
      this.#incomplete = incomplete
      onPreview?.()
    }
    return {
      events: events.map(({ type }) => type),
      last: events.at(-1)!,
      items: events.findLast((e) => e.type === "diagnostics")?.items ?? [],
      firstPreviewMs,
      totalMs: performance.now() - start,
    }
  }

  /** What the viewer has, with the dark pixels of the pages it can draw. */
  shown() {
    return {
      incomplete: this.#incomplete,
      pages: this.#pages.map(({ image, version, width, height, links }) => ({
        version,
        width,
        height,
        links: links.length,
        ink: image ? inkOf(image.bitmap as ImageBitmap) : null,
      })),
    }
  }

  async draw(pages: number[], scale: number) {
    const images = await this.#session.drawPages!(pages, scale)
    return images.map(({ page, version, bitmap }) => {
      const ink = inkOf(bitmap as ImageBitmap)
      const { width } = bitmap
      bitmap.close()
      return { page, version, ink, width }
    })
  }

  async exportPdf() {
    const { data, diagnostics } = await this.#session.export("pdf")
    let text = ""
    for (const byte of data ?? []) text += String.fromCharCode(byte)
    return { base64: btoa(text), items: diagnostics }
  }

  async prepare(path: string, line: number) {
    const start = performance.now()
    await this.#session.prepare!({ path: projectPath(path), line })
    return performance.now() - start
  }

  sourceToPage = (path: string, line: number) =>
    this.#session.sourceToPage!({ path: projectPath(path), line })
  commands = () => this.#session.commands!()
  cancel = () => this.#session.cancel()
  close = () => this.#session.close()
}

function inkOf(bitmap: ImageBitmap): number {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext("2d")!
  context.drawImage(bitmap, 0, 0)
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)
  let dark = 0
  for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) dark++
  return dark
}

const contractText = [
  String.raw`\documentclass{article}`,
  String.raw`\newcommand{\unitexname}[1]{Hello #1}`,
  String.raw`\begin{document}`,
  String.raw`\unitexname{world}, see page \pageref{end}.`,
  String.raw`\newpage`,
  String.raw`Second page\label{end}`,
  String.raw`\end{document}`,
  "",
].join("\n")

const contract = async () =>
  compilerDriverContract({
    createDriver: async () => (await loadTexyon()).createTexyonDriver(),
    project: await snapshot({ "main.tex": contractText }),
    broken: {
      changes: await changesOf({
        "main.tex": contractText.replace("Second", String.raw`\nosuch Second`),
      }),
      at: { path: projectPath("main.tex"), line: 6 },
    },
    methods: [
      "sourceToPage",
      "pageToSource",
      "commands",
      "drawPages",
      "prepare",
    ],
    visible: { path: projectPath("main.tex"), line: 4 },
    command: "unitexname",
  })

const texyonTest = {
  contractNames: async () => (await contract()).map(({ name }) => name),
  runContract: async (name: string) =>
    (await contract()).find((item) => item.name === name)!.run(),

  async open(
    files: TestFiles,
    {
      main,
      bundleUrl = packages,
      ...rest
    }: { main?: string; bundleUrl?: string | null; timeoutMs?: number } = {}
  ) {
    const { createTexyonDriver } = await loadTexyon()
    const driver = createTexyonDriver(bundleUrl === null ? {} : { bundleUrl })
    const session = await driver.open(await snapshot(files, main), {
      ...options,
      ...rest,
    })
    return new TestSession(session)
  },
}

export type TexyonTest = typeof texyonTest

declare global {
  var texyonTest: TexyonTest
  /** For tests that need the same one in several calls. */
  var texyonSession: TestSession | undefined
}
globalThis.texyonTest = texyonTest
document.title = "ready"

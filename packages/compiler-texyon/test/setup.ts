import { readFileSync } from "node:fs"
import { join } from "node:path"

import type {
  BitmapPage,
  CompileEvent,
  CompileRequest,
  Diagnostic,
  Preview,
} from "@unitex/compiler-api"
import {
  projectPath,
  type FileChange,
  type FileContent,
  type ProjectPath,
} from "@unitex/project-model"

import { runBibtex } from "@unitex/bibtex"
import type { PackageState } from "../src/engine.ts"
import { TexyonSession, type SessionTools } from "../src/session.ts"
import {
  NodeEngine,
  TestBitmap,
  type Bundle,
  type NodeEngineOptions,
} from "./node-engine.ts"

const assets = join(import.meta.dirname, "../assets")
const bibtex = WebAssembly.compile(
  readFileSync(new URL(import.meta.resolve("@unitex/bibtex/bibtex.wasm")))
)

export type Files = Record<string, string | Uint8Array<ArrayBuffer>>

let binaries = 0
const contentOf = (file: Files[string]): FileContent =>
  typeof file === "string"
    ? { kind: "text", text: file }
    : { kind: "binary", hash: `test-${binaries++}` as never, bytes: file }

export const changesOf = (files: Files): FileChange[] =>
  Object.entries(files).map(([path, file]) => ({
    type: "write",
    path: projectPath(path),
    content: contentOf(file),
  }))

export interface Build {
  events: CompileEvent[]
  last: CompileEvent
  items: Diagnostic[]
  previews: Extract<Preview, { kind: "bitmap-pages" }>[]
}

/** A session with the real engine, and a viewer that applies its previews. */
export class TestSession {
  readonly engines: NodeEngine[] = []
  readonly session: TexyonSession
  bibtexRuns = 0
  /**
   * How long each call of the engine seems to take. What the session does
   * depends on that, so the tests must not depend on the computer.
   */
  callMs = 0
  /** How often it paused. */
  pauses = 0
  /** What a pause does, instead of taking time. */
  onPause = () => {}
  /** What the viewer shows. */
  pages: BitmapPage[] = []
  incomplete = false
  readonly packages: PackageState
  #revision = 0

  constructor(files: Files, main: string, options: NodeEngineOptions = {}) {
    this.packages = {
      index: options.bundle ? "ready" : "none",
      unread: new Set(),
    }
    const tools: SessionTools = {
      startEngine: async (main) => {
        const engine = await NodeEngine.start(main, options)
        this.engines.push(engine)
        return { engine, packages: this.packages }
      },
      now: () =>
        this.callMs *
        this.engines.reduce((sum, { calls }) => sum + calls.length, 0),
      wait: async () => {
        this.pauses++
        this.onPause()
      },
      packagesReady: async () => {},
      bibtex: async (files) => {
        this.bibtexRuns++
        return runBibtex(await bibtex, files)
      },
      style: async (name) => {
        try {
          return readFileSync(join(assets, "bst", name))
        } catch {
          return options.bundle?.read(name) ?? null
        }
      },
    }
    const contents = new Map<ProjectPath, FileContent>(
      Object.entries(files).map(([path, file]) => [
        projectPath(path),
        contentOf(file),
      ])
    )
    this.session = new TexyonSession(contents, projectPath(main), tools)
  }

  get engine(): NodeEngine {
    return this.engines.at(-1)!
  }

  update(files: Files, removed: string[] = []) {
    this.#revision++
    this.session.update([
      ...changesOf(files),
      ...removed.map((path): FileChange => ({
        type: "delete",
        path: projectPath(path),
      })),
    ])
  }

  async compile(
    request: Omit<CompileRequest, "revision"> = {},
    onEvent?: (event: CompileEvent) => void
  ): Promise<Build> {
    const events: CompileEvent[] = []
    const revision = this.#revision
    await this.session.compile({ revision, ...request }, (event) => {
      if (event.type === "preview") this.#show(event.output)
      events.push(event)
      onEvent?.(event)
    })
    return {
      events,
      last: events.at(-1)!,
      items: events.findLast((e) => e.type === "diagnostics")?.items ?? [],
      previews: events.flatMap((e) =>
        e.type === "preview" && e.output.kind === "bitmap-pages"
          ? [e.output]
          : []
      ),
    }
  }

  #show(preview: Preview) {
    if (preview.kind !== "bitmap-pages") throw new Error("Not bitmaps")
    if (preview.full) {
      for (const { image } of this.pages) image?.bitmap.close()
      this.pages = []
    }
    for (const page of preview.pages) {
      this.pages[page.page]?.image?.bitmap.close()
      this.pages[page.page] = page
    }
    if (preview.complete) {
      for (const page of this.pages.splice(preview.pageCount)) {
        page.image?.bitmap.close()
      }
    }
    this.incomplete = preview.incomplete
  }

  /** Every page as the engine draws it, to compare with another session's. */
  async draw(scale = 1) {
    const all = this.pages.map((_, page) => page)
    const images = await this.session.drawPages(all, scale)
    return images.map(({ page, version, bitmap }) => {
      const { pixels, width, height } = bitmap as TestBitmap
      const { links, destinations } = this.pages[page]!
      const isShown = version === this.pages[page]!.version
      const result = {
        size: [width, height],
        hash: hash(pixels),
        ink: inkOf(pixels),
        isShown,
        links,
        destinations,
      }
      bitmap.close()
      return result
    })
  }

  /** As when the viewer goes away. */
  leave() {
    for (const { image } of this.pages) image?.bitmap.close()
    this.pages = []
  }
}

const sessions: TestSession[] = []

/** Closes what all viewers hold. After that, no bitmap may be left. */
export function countLeaks(): number {
  for (const session of sessions.splice(0)) session.leave()
  const { open } = TestBitmap
  TestBitmap.open = 0
  return open
}

const hash = (bytes: Uint8Array) => {
  let value = 0
  for (const byte of bytes) value = (Math.imul(value, 31) + byte) | 0
  return value
}

/** Dark pixels. */
export function inkOf(pixels: Uint8Array): number {
  let dark = 0
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! < 128) dark++
  return dark
}

export async function open(
  files: Files,
  options: NodeEngineOptions & { main?: string } = {}
) {
  const session = new TestSession(files, options.main ?? "main.tex", options)
  sessions.push(session)
  await session.session.start()
  return session
}

export type { Bundle }

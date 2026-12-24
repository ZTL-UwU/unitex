/** Texyon's own module in Node, doing what its browser worker does around it. */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"

import type { CompileResult, EngineCommand, Located } from "@texyon/wasm"

import {
  Engine as Module,
  type Buffer as Region,
} from "../node_modules/@texyon/wasm/dist/engine.js"
import { HeldPreview } from "../node_modules/@texyon/wasm/dist/preview.js"
import { untar } from "../node_modules/@texyon/wasm/dist/tar.js"
import {
  parseTtbHeader,
  TtbIndex,
} from "../node_modules/@texyon/wasm/dist/ttb.js"
import type { Engine } from "../src/engine.ts"

const dist = join(import.meta.dirname, "../node_modules/@texyon/wasm/dist")
const wasm = WebAssembly.compile(readFileSync(join(dist, "texyon_wasm.wasm")))
const pack = untar(
  new Uint8Array(gunzipSync(readFileSync(join(dist, "texyon-pack.tar.gz"))))
)
const manifest = JSON.parse(
  new TextDecoder().decode(pack.get("manifest.json"))
) as { format: string; files: Record<string, number> }

/** Stands in for `ImageBitmap`. Whoever gets one has to close it once. */
export class TestBitmap {
  static open = 0
  readonly width: number
  readonly height: number
  #pixels: Uint8Array | null

  constructor(width: number, height: number, pixels: Uint8Array) {
    this.width = width
    this.height = height
    this.#pixels = pixels
    TestBitmap.open++
  }

  get pixels(): Uint8Array {
    if (!this.#pixels) throw new Error("The bitmap is closed")
    return this.#pixels
  }

  close() {
    if (!this.#pixels) throw new Error("The bitmap is closed already")
    this.#pixels = null
    TestBitmap.open--
  }
}

/** A file in the bundle's format. test/record-packages.ts makes one. */
export class Bundle {
  readonly #data: Uint8Array
  readonly #index: TtbIndex

  constructor(path: string) {
    this.#data = readFileSync(path)
    const { indexOffset, indexGzLength } = parseTtbHeader(this.#data)
    this.#index = TtbIndex.parse(
      gunzipSync(this.#part(indexOffset, indexGzLength)).toString()
    )
  }

  #part(offset: number, length: number) {
    return this.#data.subarray(offset, offset + length)
  }

  read(name: string): Uint8Array | null {
    const at = this.#index.resolve(name)
    return at && new Uint8Array(gunzipSync(this.#part(at.offset, at.gzLength)))
  }
}

interface Report extends Omit<CompileResult, "preview" | "rasters"> {
  status: string
  message?: string
  published: boolean
  pageCount: number
  pageInfo: {
    index: number
    size: [number, number]
    overlay: { links: []; destinations: [] }
  }[]
  log: { keep: number; append: string[] }
  diagnostics: { keep: number; append: [] }
  rasters: (Region & { index: number })[]
  pages: (Region & { index: number })[]
  rerun: boolean
  rect: Located["rect"] | null
  boxes?: Located["boxes"]
  source: { path: string; line: number } | null
  commands: EngineCommand[]
}

export interface NodeEngineOptions {
  bundle?: Bundle | null
  /** As if the bundle's index arrived only after the first compile. */
  isLate?: boolean
}

export class NodeEngine implements Engine {
  /** Calls so far, for tests of what the session asks for. */
  readonly calls: string[] = []
  /** A test can make the next call fail as a broken engine does. */
  failNext = 0
  #module!: Module
  readonly #main: string
  readonly #options: NodeEngineOptions
  readonly #sources = new Map<string, { text: string; revision: number }>()
  #binaries = new Map<string, Uint8Array>()
  readonly #preview = new HeldPreview()
  #revision = 0
  #compiled = false
  #missed = false
  #scale = 1
  /** One call at a time, in order. */
  #queue: Promise<unknown> = Promise.resolve()

  private constructor(main: string, options: NodeEngineOptions) {
    this.#main = main
    this.#options = options
  }

  static async start(main: string, options: NodeEngineOptions = {}) {
    const engine = new NodeEngine(main, options)
    const module = await wasm
    engine.#module = await Module.start(
      (imports) => WebAssembly.instantiate(module, imports),
      {
        readFile: (name) => engine.#read(name),
        readSource: (path) => engine.#sources.get(path)?.text,
        log: () => {},
      }
    )
    engine.#open()
    return engine
  }

  #open() {
    this.#call({
      op: "open",
      format: manifest.format,
      primary: this.#main,
      raster: true,
      // So that `\today` is the same in every test.
      buildDate: 1_766_534_400,
    })
    this.#compiled = false
  }

  #read(name: string): Uint8Array | null {
    const path = name.replace(/^\/doc\//, "").replace(/^(?:\.\/)+/, "")
    const own = this.#binaries.get(path)
    if (own) return own
    if (name in manifest.files) return pack.get(name) ?? null
    if (this.#options.isLate && this.#options.bundle) {
      this.#missed = true
      return null
    }
    return this.#options.bundle?.read(name) ?? null
  }

  #call(request: { op: string } & Record<string, unknown>): Report {
    if (this.failNext > 0 && request.op !== "shutdown") {
      this.failNext--
      throw new Error("unreachable")
    }
    const reply = this.#module.call(request) as unknown as Report
    if (reply.status === "error") throw new Error(reply.message)
    return reply
  }

  #next<T>(name: string, work: () => T): Promise<T> {
    this.calls.push(name)
    const result = this.#queue.then(work)
    this.#queue = result.catch(() => {})
    return result
  }

  #present(report: Report): CompileResult {
    for (const page of report.pages) this.#module.take(page)
    const preview = this.#preview.absorb({
      published: report.published,
      pageCount: report.pageCount,
      pages: report.pageInfo.map(({ index, size, overlay }) => ({
        index,
        size,
        ...overlay,
        svg: null,
      })),
      log: report.log,
      diagnostics: report.diagnostics,
    })
    const provisional = this.#missed
    if (provisional) {
      this.#missed = false
      this.#options.isLate = false
    }
    return {
      ...report,
      provisional,
      preview,
      rasters: this.#bitmaps(report.rasters, this.#scale),
    }
  }

  #bitmaps(rasters: Report["rasters"], scale: number) {
    return rasters.flatMap(({ index, ptr, len }) => {
      const data = this.#module.take({ ptr, len })
      const view = new DataView(data.buffer, data.byteOffset)
      const page = this.#preview.current.pages[index]
      if (!page) return []
      const bitmap = new TestBitmap(
        view.getUint32(0, true),
        view.getUint32(4, true),
        data.subarray(8)
      )
      return [{ index, version: page.version, scale, bitmap }]
    })
  }

  compile(
    files: string | Record<string, unknown>,
    viewport?: [number, number],
    scale = 1
  ) {
    return this.#next("compile", () => {
      const binaries = new Map<string, Uint8Array>()
      const seen = new Set<string>()
      for (const [path, content] of Object.entries(files)) {
        if (content instanceof Uint8Array) {
          binaries.set(path, content)
          continue
        }
        seen.add(path)
        const text = content as string
        if (this.#sources.get(path)?.text !== text) {
          this.#sources.set(path, { text, revision: ++this.#revision })
        }
      }
      for (const path of this.#sources.keys()) {
        if (!seen.has(path)) this.#sources.delete(path)
      }
      const isNew =
        binaries.size !== this.#binaries.size ||
        [...binaries].some(([path, data]) => this.#binaries.get(path) !== data)
      this.#binaries = binaries
      if (isNew && this.#compiled) {
        this.#call({ op: "shutdown" })
        this.#open()
      }
      this.#compiled = true
      this.#scale = scale
      const report = this.#call({
        op: "compile",
        files: Object.fromEntries(
          Array.from(this.#sources, ([path, { revision }]) => [path, revision])
        ),
        edits: {},
        viewport,
        scale,
      })
      return this.#present(report)
    })
  }

  continueTail() {
    return this.#next("continueTail", () => {
      const report = this.#call({ op: "continueTail" })
      return report.status === "idle" ? null : this.#present(report)
    })
  }

  raster(pages: number[], scale: number) {
    return this.#next("raster", () => {
      const reply = this.#call({ op: "raster", pages, scale })
      return this.#bitmaps(reply.pages, scale)
    })
  }

  commands() {
    return this.#next("commands", () => this.#call({ op: "commands" }).commands)
  }

  forwardSearch(path: string, line: number) {
    return this.#next("forwardSearch", () => {
      const reply = this.#call({ op: "forwardSearch", path, line })
      const { rect, boxes } = reply
      return rect && { rect, boxes: boxes ?? [] }
    })
  }

  backwardSearch(pageIndex: number, hBp: number, vBp: number) {
    return this.#next("backwardSearch", () => {
      return this.#call({ op: "backwardSearch", pageIndex, hBp, vBp }).source
    })
  }

  exportPdf() {
    return this.#next("exportPdf", () => {
      let passes = 0
      let report: Report
      let result: CompileResult | null = null
      do {
        for (const { bitmap } of result?.rasters ?? []) bitmap.close()
        report = this.#call({ op: "fullPass" })
        result = this.#present(report)
        if (result.aborted) throw new Error(result.aborted)
        passes++
      } while (report.rerun && passes < 5)
      const reply = this.#call({ op: "export", now: 1_766_534_400 })
      const pdf = this.#module.take(reply as unknown as Region)
      const unsettled = report.rerun
      return { pdf, result, passes, unsettled, elapsedMs: 0 }
    })
  }

  async close() {}
}

const recorded = join(import.meta.dirname, "packages.ttb")
/** The packages that the samples need and the engine's own pack lacks. */
export const packages = existsSync(recorded) ? new Bundle(recorded) : null

/** A file that comes with the engine. */
export const packFile = (name: string) => new Uint8Array(pack.get(name)!)

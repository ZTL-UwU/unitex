import type { PageLocation, PageRange, Preview } from "@unitex/compiler-api"
import { createPreview, type PreviewController } from "@unitex/preview"
import startPdf from "@unitex/preview/samples/start.pdf?url&no-inline"
import editPdf from "@unitex/preview/samples/edit.pdf?url&no-inline"
import growPdf from "@unitex/preview/samples/grow.pdf?url&no-inline"
import insertPdf from "@unitex/preview/samples/insert.pdf?url&no-inline"
import startTypst from "@unitex/preview/samples/start.typst?url&no-inline"
import editTypst from "@unitex/preview/samples/edit.typst?url&no-inline"
import growTypst from "@unitex/preview/samples/grow.typst?url&no-inline"
import insertTypst from "@unitex/preview/samples/insert.typst?url&no-inline"

import { DrawnPages } from "./preview-drawn.ts"
import {
  samplePage,
  type Step,
  steps,
  toBitmap,
  toSvg,
} from "./preview-pages.ts"

/**
 * Plays the part of the compiler and of the scheduler: it sends made-up pages
 * or recorded data, and follows the same rules. The end-to-end tests drive it
 * from the browser's console, as `samplePreview`.
 */
export interface SampleOptions {
  kind: Preview["kind"]
  /** For pages that are made up here. The recorded documents have 100. */
  pageCount: number
  incomplete: boolean
  /** Sends a good document first, and only broken ones after that. */
  broken: boolean
}

const recorded = {
  "start.pdf": startPdf,
  "edit.pdf": editPdf,
  "grow.pdf": growPdf,
  "insert.pdf": insertPdf,
  "start.typst": startTypst,
  "edit.typst": editTypst,
  "grow.typst": growTypst,
  "insert.typst": insertTypst,
}

export class SampleCompiler {
  readonly preview: PreviewController
  /** What the viewer has told us. */
  readonly clicks: PageLocation[] = []
  readonly openedLinks: string[] = []
  view: { viewport: PageRange; scale: number } | null = null
  fullPreviews = 0
  /** Bitmaps that were given away, to check that all get closed. */
  readonly bitmaps: ImageBitmap[] = []
  /** How long `drawPages` takes, in milliseconds. */
  drawTime = 5

  private readonly options: SampleOptions
  private step: Step = "start"
  private version = 0
  private drawn: DrawnPages | undefined
  /** The version that each page has now. */
  private versions: number[] = []

  constructor(options: SampleOptions) {
    this.options = options
    this.preview = createPreview({
      onNeedFull: () => void this.sendFull(),
      drawPages: (pages, scale) => this.drawPages(pages, scale),
      onView: (view) => (this.view = view),
      onPageClick: (location) => this.clicks.push(location),
      onOpenLink: (url) => this.openedLinks.push(url),
    })
    void this.sendFull()
  }

  private get pageCount(): number {
    return this.options.pageCount + (this.step === "insert" ? 1 : 0)
  }

  async sendFull(): Promise<void> {
    const { kind, broken } = this.options
    if (broken && this.fullPreviews > 0) {
      this.fullPreviews++
      this.preview.show({ kind: "pdf", data: new Uint8Array([1, 2, 3]) })
      return
    }
    this.fullPreviews++
    if (kind === "pdf") {
      const data = await load(`${this.step}.pdf`)
      this.preview.show({ kind, data })
      if (broken) await this.sendFull()
    } else if (kind === "typst-vector") {
      const before = steps.slice(0, steps.indexOf(this.step) + 1)
      const parts = await Promise.all(before.map((s) => load(`${s}.typst`)))
      parts.forEach((data, i) =>
        this.preview.show({ kind, full: i === 0, data })
      )
    } else {
      if (kind === "drawn-pages") this.drawn ??= await DrawnPages.load()
      this.versions = Array.from(
        { length: this.pageCount },
        () => ++this.version
      )
      this.sendPages([0, this.pageCount - 1], { full: true, complete: true })
    }
  }

  /** What happens when someone types: sends what the step changes. */
  async go(step: Step): Promise<void> {
    this.step = step
    const { kind } = this.options
    if (kind === "pdf") {
      this.preview.show({ kind, data: await load(`${step}.pdf`) })
    } else if (kind === "typst-vector") {
      const data = await load(`${step}.typst`)
      this.preview.show({ kind, full: false, data })
    } else if (step === "insert") {
      // Every page number changes, and the pages in view come first.
      this.versions = Array.from(
        { length: this.pageCount },
        () => ++this.version
      )
      const { first, last } = this.view!.viewport
      this.sendPages([first, last], { full: false, complete: false })
      await new Promise((resolve) => setTimeout(resolve, 100))
      this.sendPages([0, this.pageCount - 1], { full: false, complete: true })
    } else {
      this.versions[0] = ++this.version
      this.sendPages([0, 0], { full: false, complete: true })
    }
  }

  private sendPages(
    [first, last]: [number, number],
    state: { full: boolean; complete: boolean }
  ): void {
    const { kind, incomplete } = this.options
    if (kind === "pdf" || kind === "typst-vector") return
    const range = Array.from({ length: last - first + 1 }, (_, i) => first + i)
    const common = {
      ...state,
      incomplete,
      pageCount: this.pageCount,
    }
    const pages = range.map((page) => {
      const { items, ...info } = samplePage(page, this.step)
      return { page, version: this.versions[page]!, items, ...info }
    })
    if (kind === "svg-pages") {
      this.preview.show({
        kind,
        ...common,
        pages: pages.map(({ items, ...page }) => ({
          ...page,
          svg: toSvg({ items, ...page }),
        })),
      })
      return
    }
    if (kind === "drawn-pages") {
      this.preview.show({
        kind,
        ...common,
        fonts: state.full ? this.drawn!.fonts : [],
        images: [],
        pages: pages.map(({ items, ...page }) => ({
          ...page,
          pdf: null,
          parts: this.drawn!.parts({ items, ...page }),
        })),
      })
      return
    }
    // Like Texyon, it sends the pages in view with their images.
    const { viewport, scale } = this.view ?? {}
    this.preview.show({
      kind,
      ...common,
      pages: pages.map(({ items, ...page }) => ({
        ...page,
        image:
          viewport &&
          scale &&
          page.page >= viewport.first &&
          page.page <= viewport.last
            ? {
                page: page.page,
                version: page.version,
                scale,
                bitmap: this.keep(toBitmap({ items, ...page }, scale)),
              }
            : null,
      })),
    })
  }

  private keep(bitmap: ImageBitmap): ImageBitmap {
    this.bitmaps.push(bitmap)
    return bitmap
  }

  private async drawPages(pages: number[], scale: number) {
    const { step } = this
    const wanted = pages.map((page) => ({
      page,
      version: this.versions[page]!,
    }))
    await new Promise((resolve) => setTimeout(resolve, this.drawTime))
    return wanted.map(({ page, version }) => ({
      page,
      version,
      scale,
      bitmap: this.keep(toBitmap(samplePage(page, step), scale)),
    }))
  }
}

async function load(name: keyof typeof recorded) {
  const response = await fetch(recorded[name])
  return new Uint8Array(await response.arrayBuffer())
}

const kinds: Record<string, Preview["kind"]> = {
  svg: "svg-pages",
  bitmap: "bitmap-pages",
  drawn: "drawn-pages",
  typst: "typst-vector",
  pdf: "pdf",
}

let compiler: SampleCompiler | undefined

/**
 * One for the whole page. `?preview=svg` and so on chooses the kind, and
 * `?pages=400` the number of pages.
 */
export function sampleCompiler(
  defaults: Partial<SampleOptions> = {}
): SampleCompiler {
  if (compiler) return compiler
  const query = new URLSearchParams(location.search)
  compiler = new SampleCompiler({
    kind: "bitmap-pages",
    incomplete: false,
    broken: false,
    ...defaults,
    ...(query.has("preview") && { kind: kinds[query.get("preview")!]! }),
    pageCount: Number(query.get("pages") ?? 12),
  })
  Object.assign(globalThis, { samplePreview: compiler })
  return compiler
}

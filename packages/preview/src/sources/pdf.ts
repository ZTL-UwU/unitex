import type { PageLocation, Preview } from "@unitex/compiler-api"
import {
  AnnotationMode,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type PageViewport,
  PDFWorker,
  TextLayer,
  VerbosityLevel,
} from "pdfjs-dist"
import PdfJsWorker from "pdfjs-dist/build/pdf.worker.mjs?worker"

import type { Size } from "../state/layout.ts"
import type { PageLink } from "../state/links.ts"
import { findPage, type Parts, similarity } from "../state/match.ts"
import { PdfFiles } from "./pdf-files.ts"
import type {
  Drawing,
  DrawRequest,
  Overlay,
  Reader,
  Source,
  SourcePage,
} from "./source.ts"

interface Document {
  number: number
  proxy: PDFDocumentProxy
  pages: PDFPageProxy[]
  sizes: Size[]
}

/** After this, a document that does not open counts as broken. */
const patience = 30_000

/**
 * A PDF, drawn by PDF.js. We use its page drawing and its text layer. We leave
 * out its annotation layer and its scripting, so forms are only pictures and no
 * code in the document runs.
 */
export class PdfSource implements Source {
  readonly kind = "pdf"
  readonly incomplete = false
  readonly drawsParts = true
  readonly parallel = 2
  pages: readonly SourcePage[] = []

  private thread: Worker | null = null
  private worker: PDFWorker | null = null
  private document: Document | null = null
  private count = 0

  async apply(preview: Preview, reader: Reader): Promise<{ moved: number }> {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    const before = this.document
    const next = await this.open(preview.data)
    let found: number | null = null
    if (before && reader.page < before.pages.length) {
      const old = [await textOf(before.pages[reader.page]!)]
      found = await findPage(
        reader.page,
        next.pages.length,
        next.pages.length - before.pages.length,
        async (page) => similarity(old, [await textOf(next.pages[page]!)])
      )
    }
    this.document = next
    this.pages = next.sizes.map((size, page) => ({
      key: `${next.number}.${page}`,
      size,
    }))
    // What it has drawn stays on the screen until the new pages are ready.
    void before?.proxy.loadingTask.destroy()
    return { moved: found === null ? 0 : found - reader.page }
  }

  private async open(data: Uint8Array): Promise<Document> {
    this.thread ??= new PdfJsWorker()
    this.worker ??= PDFWorker.create({ port: this.thread })
    const task = getDocument({
      data,
      worker: this.worker,
      BinaryDataFactory: PdfFiles,
      useWorkerFetch: false,
      enableXfa: false,
      // Fonts that are not in the PDF come from our files, not the computer's.
      useSystemFonts: false,
      verbosity: VerbosityLevel.ERRORS,
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer")), patience)
    })
    const load = async () => {
      const proxy = await task.promise
      const pages = await Promise.all(
        Array.from({ length: proxy.numPages }, (_, i) => proxy.getPage(i + 1))
      )
      const sizes = pages.map((page) => {
        const { width, height } = page.getViewport({ scale: 1 })
        return { width, height }
      })
      return { number: ++this.count, proxy, pages, sizes }
    }
    try {
      return await Promise.race([load(), late])
    } catch (error) {
      void task.destroy()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async draw(request: DrawRequest): Promise<Drawing | null> {
    const { page, scale, area, pixelWidth, pixelHeight, signal } = request
    const proxy = this.document!.pages[page]!
    const { size } = this.pages[page]!
    const key = this.pages[page]!.key!
    const canvas = document.createElement("canvas")
    canvas.width = area?.pixelWidth ?? pixelWidth
    canvas.height = area?.pixelHeight ?? pixelHeight
    const task = proxy.render({
      canvas,
      viewport: proxy.getViewport({ scale }),
      transform: area && [1, 0, 0, 1, -area.x * scale, -area.y * scale],
      annotationMode: AnnotationMode.ENABLE,
    })
    const stop = () => task.cancel()
    signal.addEventListener("abort", stop)
    try {
      await task.promise
    } catch (error) {
      canvas.width = 0
      if (signal.aborted) return null
      throw error
    } finally {
      signal.removeEventListener("abort", stop)
    }
    return {
      element: canvas,
      key,
      size: size!,
      scale,
      overlay: area ? undefined : overlayOf(proxy),
    }
  }

  async find(to: Exclude<PageLink["to"], { url: string }>) {
    const { document } = this
    if (!document) return null
    const place =
      "destination" in to
        ? await document.proxy.getDestination(to.destination)
        : "pdf" in to
          ? to.pdf
          : null
    if (!place) return null
    // [page, { name: "XYZ" }, left, top, zoom], or another name.
    const [target, how, ...numbers] = place as [
      { num: number; gen: number } | number,
      { name: string } | undefined,
      ...(number | null)[],
    ]
    const page =
      typeof target === "number"
        ? target
        : await document.proxy.getPageIndex(target)
    const viewport = document.pages[page]?.getViewport({ scale: 1 })
    if (!viewport) return null
    const [left, top] = {
      XYZ: [numbers[0], numbers[1]],
      FitH: [null, numbers[0]],
      FitBH: [null, numbers[0]],
      FitR: [numbers[0], numbers[3]],
    }[how?.name ?? ""] ?? [null, null]
    const [x, y] = pointIn(
      viewport,
      left ?? viewport.viewBox[0]!,
      top ?? viewport.viewBox[3]!
    )
    return { page, x, y } satisfies PageLocation
  }

  dispose(): void {
    void this.document?.proxy.loadingTask.destroy()
    this.document = null
    this.worker?.destroy()
    this.worker = null
    // PDF.js does not end a worker that it did not start.
    this.thread?.terminate()
    this.thread = null
  }
}

/** From the PDF's coordinates, whose origin is at the bottom, to ours. */
const pointIn = (viewport: PageViewport, x: number, y: number) =>
  viewport.convertToViewportPoint(x, y) as [number, number]

async function textOf(page: PDFPageProxy): Promise<Parts> {
  const { items } = await page.getTextContent()
  return new Set(
    items.flatMap((item) => ("str" in item && item.str.trim() ? item.str : []))
  )
}

async function overlayOf(page: PDFPageProxy): Promise<Overlay> {
  const viewport = page.getViewport({ scale: 1 })
  const text = document.createElement("div")
  const layer = new TextLayer({
    textContentSource: page.streamTextContent(),
    container: text,
    viewport,
  })
  const [annotations] = await Promise.all([
    page.getAnnotations() as Promise<Annotation[]>,
    layer.render(),
  ])
  const links = annotations.flatMap(({ subtype, rect, url, dest }) => {
    if (subtype !== "Link") return []
    const [x1, y1] = pointIn(viewport, rect[0], rect[1])
    const [x2, y2] = pointIn(viewport, rect[2], rect[3])
    const box = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    }
    const to: PageLink["to"] | null = url
      ? { url }
      : typeof dest === "string"
        ? { destination: dest }
        : dest
          ? { pdf: dest }
          : null
    return to ? [{ box, to }] : []
  })
  return { links, text }
}

/** The parts of PDF.js's untyped annotations that we use. */
interface Annotation {
  subtype: string
  rect: [number, number, number, number]
  url?: string
  dest?: string | unknown[] | null
}

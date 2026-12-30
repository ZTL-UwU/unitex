import type { PageLocation } from "@unitex/compiler-api"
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
import type { PageText } from "../state/page-text.ts"
import { PdfFiles } from "./pdf-files.ts"
import type { DrawRequest, Overlay } from "./source.ts"

export interface PdfDocument {
  proxy: PDFDocumentProxy
  pages: PDFPageProxy[]
  sizes: Size[]
}

/** After this, a document that does not open counts as broken. */
const patience = 30_000

/**
 * Opens PDFs with PDF.js, in one worker. We use its page drawing and its text
 * layer. We leave out its annotation layer and its scripting, so forms are only
 * pictures and no code in the document runs.
 */
export class PdfReader {
  private thread: Worker | null = null
  private worker: PDFWorker | null = null

  /** Takes the data over: the caller must not use it again. */
  async open(data: Uint8Array): Promise<PdfDocument> {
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
      return { proxy, pages, sizes }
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

  dispose(): void {
    this.worker?.destroy()
    this.worker = null
    // PDF.js does not end a worker that it did not start.
    this.thread?.terminate()
    this.thread = null
  }
}

/** Null if it was stopped. The paper is white unless it is transparent. */
export async function drawPdfPage(
  page: PDFPageProxy,
  {
    scale,
    area,
    pixelWidth,
    pixelHeight,
    signal,
    isTransparent = false,
  }: Omit<DrawRequest, "page"> & { isTransparent?: boolean }
): Promise<HTMLCanvasElement | null> {
  const canvas = document.createElement("canvas")
  canvas.width = area?.pixelWidth ?? pixelWidth
  canvas.height = area?.pixelHeight ?? pixelHeight
  const task = page.render({
    // PDF.js would make the canvas opaque.
    ...(isTransparent
      ? {
          canvas: null,
          canvasContext: canvas.getContext("2d")!,
          background: "transparent",
        }
      : { canvas }),
    viewport: page.getViewport({ scale }),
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
  return canvas
}

/** Where a link leads. Null if that is not on any page. */
export async function findInPdf(
  document: PdfDocument,
  to: Exclude<PageLink["to"], { url: string }>
): Promise<PageLocation | null> {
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
  return { page, x, y }
}

/** From the PDF's coordinates, whose origin is at the bottom, to ours. */
const pointIn = (viewport: PageViewport, x: number, y: number) =>
  viewport.convertToViewportPoint(x, y) as [number, number]

/** The pieces of text on a page. */
export async function pdfText(page: PDFPageProxy): Promise<Set<string>> {
  const { items } = await page.getTextContent()
  return new Set(
    items.flatMap((item) => ("str" in item && item.str.trim() ? item.str : []))
  )
}

/** The same with where they are. Text that is not level is left out. */
export async function pdfTexts(
  proxy: PDFPageProxy,
  page: number
): Promise<PageText[]> {
  const viewport = proxy.getViewport({ scale: 1 })
  const { items } = await proxy.getTextContent()
  return items.flatMap((item) => {
    if (!("str" in item) || !item.str.trim()) return []
    const [a, b, , , e, f] = item.transform as number[]
    if (!(a! > 0) || Math.abs(b!) > 0.01 * a!) return []
    const [x, baseline] = pointIn(viewport, e!, f!)
    const height = item.height || a!
    // Most letters are this much over and under the line.
    return {
      page,
      x,
      y: baseline - 0.8 * height,
      width: item.width,
      height,
      text: item.str,
    }
  })
}

export async function pdfOverlay(page: PDFPageProxy): Promise<Overlay> {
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

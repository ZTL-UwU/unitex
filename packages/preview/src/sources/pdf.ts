import type { Preview } from "@unitex/compiler-api"

import type { PageLink } from "../state/links.ts"
import { findPage, similarity } from "../state/match.ts"
import type { PageText } from "../state/page-text.ts"
import {
  drawPdfPage,
  findInPdf,
  type PdfDocument,
  pdfOverlay,
  PdfReader,
  pdfText,
  pdfTexts,
} from "./pdf-document.ts"
import type {
  Drawing,
  DrawRequest,
  Reader,
  Source,
  SourcePage,
} from "./source.ts"

/** A PDF, drawn by PDF.js. */
export class PdfSource implements Source {
  readonly kind = "pdf"
  readonly complete = true
  readonly incomplete = false
  readonly drawsParts = true
  readonly hasText = true
  readonly parallel = 2
  pages: readonly SourcePage[] = []

  private readonly reader = new PdfReader()
  private document: PdfDocument | null = null
  private count = 0

  async apply(preview: Preview, reader: Reader): Promise<{ moved: number }> {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    const before = this.document
    const next = await this.reader.open(preview.data)
    let found: number | null = null
    if (before && reader.page < before.pages.length) {
      const old = [await pdfText(before.pages[reader.page]!)]
      found = await findPage(
        reader.page,
        next.pages.length,
        next.pages.length - before.pages.length,
        async (page) => similarity(old, [await pdfText(next.pages[page]!)])
      )
    }
    this.document = next
    const number = ++this.count
    this.pages = next.sizes.map((size, page) => ({
      key: `${number}.${page}`,
      size,
    }))
    // What it has drawn stays on the screen until the new pages are ready.
    void before?.proxy.loadingTask.destroy()
    return { moved: found === null ? 0 : found - reader.page }
  }

  async draw(request: DrawRequest): Promise<Drawing | null> {
    const proxy = this.document!.pages[request.page]!
    const { size, key } = this.pages[request.page]!
    const element = await drawPdfPage(proxy, request)
    if (!element) return null
    return {
      element,
      key: key!,
      size: size!,
      scale: request.scale,
      overlay: request.area ? undefined : pdfOverlay(proxy),
    }
  }

  async find(to: Exclude<PageLink["to"], { url: string }>) {
    return this.document && findInPdf(this.document, to)
  }

  async texts(): Promise<PageText[]> {
    const pages = this.document?.pages ?? []
    return (await Promise.all(pages.map(pdfTexts))).flat()
  }

  dispose(): void {
    void this.document?.proxy.loadingTask.destroy()
    this.document = null
    this.reader.dispose()
  }
}

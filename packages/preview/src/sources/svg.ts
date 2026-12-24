import type { SvgPage } from "@unitex/compiler-api"

import type { Parts } from "../state/match.ts"
import type { PageList } from "../state/pages.ts"
import { PagesSource } from "./pages-source.ts"
import type { Drawing, DrawRequest, Reader } from "./source.ts"

/** Enough of a page to know it again. */
const maxLength = 300_000

/**
 * An SVG comes from an untrusted document, so it never becomes part of the
 * app's page. Each one is the source of an `<img>`. There, browsers run no
 * scripts, load nothing, and keep its styles and ids to itself.
 */
export class SvgSource extends PagesSource {
  readonly kind = "svg-pages"
  readonly parallel = 3

  async draw({ page, signal }: DrawRequest): Promise<Drawing | null> {
    const known = this.list.pages[page] as SvgPage | undefined
    if (!known) return null
    const frame = this.frame(page)
    const element = await loadSvg(known.svg)
    return signal.aborted ? null : { ...frame, element }
  }

  protected partsOfDrawing(list: PageList, reader: Reader): Parts[] {
    return this.partsOfPage(list.pages[reader.page]!)
  }

  /** The elements, each with its attributes and text. */
  protected partsOfPage(page: PageList["pages"][number]): Parts[] {
    return [new Set((page as SvgPage).svg.slice(0, maxLength).split("<"))]
  }

  protected received(): void {}

  dispose(): void {}
}

/** Rejects if it is not a valid image. */
export async function loadSvg(svg: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.alt = ""
  image.draggable = false
  // A data: address and not a blob: one, which the content policy refuses.
  const wellFormed = svg.replace(/\p{Surrogate}/gu, "\ufffd")
  image.src = `data:image/svg+xml,${encodeURIComponent(wellFormed)}`
  await image.decode()
  return image
}

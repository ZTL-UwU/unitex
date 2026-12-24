import type { Preview } from "@unitex/compiler-api"

import type { PageLink } from "../state/links.ts"
import { findPage, type Parts, similarity } from "../state/match.ts"
import {
  applyPages,
  closeImages,
  emptyList,
  keyOf,
  type PageList,
} from "../state/pages.ts"
import {
  type Drawing,
  type DrawRequest,
  NeedFull,
  type Reader,
  type Source,
  type SourcePage,
} from "./source.ts"

export type Known = NonNullable<PageList["pages"][number]>

/** What SVG and bitmap previews have in common: the engine sends the pages. */
export abstract class PagesSource implements Source {
  abstract readonly kind: "svg-pages" | "bitmap-pages"
  readonly drawsParts = false
  abstract readonly parallel: number
  pages: readonly SourcePage[] = []

  protected list = emptyList
  /**
   * The page the reader saw, while it is on no page that has been sent. Engines
   * send the pages in view first, so it may come with the next preview.
   */
  private lost: { parts: Parts[]; count: number; page: number } | null = null

  get incomplete(): boolean {
    return this.list.incomplete
  }

  async apply(preview: Preview, reader: Reader): Promise<{ moved: number }> {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    const before = this.list
    const next = applyPages(before, preview)
    if (!next) {
      closeImages(preview)
      throw new NeedFull("Pages are missing")
    }

    const mayHaveMoved =
      preview.full || preview.pages.some(({ page }) => page === reader.page)
    const old =
      this.lost ??
      (mayHaveMoved && before.pages[reader.page]
        ? {
            parts: this.partsOfDrawing(before, reader),
            count: before.pages.length,
            page: reader.page,
          }
        : null)
    this.list = next
    // Until a page is there, it keeps the space it had.
    this.pages = next.pages.map((page, i) => ({
      key: page ? keyOf(next, i) : null,
      size: page ?? this.pages[i]?.size,
    }))
    this.received(preview)
    if (!old) return { moved: 0 }
    if (!next.complete && !next.pages[reader.page]) {
      this.lost = old
      return { moved: 0 }
    }

    const found = await findPage(
      reader.page,
      next.pages.length,
      next.pages.length - old.count,
      (page) => {
        const now = next.pages[page]
        return now ? similarity(old.parts, this.partsOfPage(now)) : null
      }
    )
    this.lost = found === null && !next.complete ? old : null
    return { moved: (found ?? reader.page) - reader.page }
  }

  readerMoved(): void {
    this.lost = null
  }

  async find(to: Exclude<PageLink["to"], { url: string }>) {
    if (!("destination" in to)) return null
    for (const [page, known] of this.list.pages.entries()) {
      const place = known?.destinations.find(
        ({ name }) => name === to.destination
      )
      if (place) return { page, x: place.x, y: place.y }
    }
    return null
  }

  abstract draw(request: DrawRequest): Promise<Drawing | null>
  abstract dispose(): void

  /** Called once the list has the pages of this preview. */
  protected abstract received(preview: Preview): void
  /** What the page looks like that the reader sees. */
  protected abstract partsOfDrawing(list: PageList, reader: Reader): Parts[]
  protected abstract partsOfPage(page: Known): Parts[]

  protected frame(page: number) {
    const known = this.list.pages[page]!
    return {
      key: keyOf(this.list, page),
      size: { width: known.width, height: known.height },
      overlay: Promise.resolve({ links: known.links }),
    }
  }
}

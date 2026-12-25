import type { PageImage, Preview } from "@unitex/compiler-api"

import type { Parts } from "../state/match.ts"
import type { PageList } from "../state/pages.ts"
import { type Known, PagesSource } from "./pages-source.ts"
import {
  canvasOf,
  type Drawing,
  type DrawRequest,
  isSameScale,
  type Reader,
} from "./source.ts"

export type DrawPages = (pages: number[], scale: number) => Promise<PageImage[]>

/** Bitmaps that the engine draws. This source owns them and closes them all. */
export class BitmapSource extends PagesSource {
  readonly kind = "bitmap-pages"
  readonly parallel = Infinity

  private readonly drawPages: DrawPages | undefined
  /** Images that came with the latest preview. */
  private readonly ready = new Map<number, PageImage>()
  /** Pages to ask for at the end of this task, by scale. */
  private asked = new Map<
    number,
    { page: number; resolve: (image: PageImage | null) => void }[]
  >()

  constructor(drawPages: DrawPages | undefined) {
    super()
    this.drawPages = drawPages
  }

  protected received(preview: Preview): void {
    if (preview.kind !== "bitmap-pages") return
    if (preview.full) this.settle()
    for (const { page, version, image } of preview.pages) {
      this.ready.get(page)?.bitmap.close()
      this.ready.delete(page)
      if (image?.page === page && image.version === version) {
        this.ready.set(page, image)
      } else image?.bitmap.close()
    }
    for (const [page, { bitmap }] of this.ready) {
      if (page < this.list.pages.length) continue
      bitmap.close()
      this.ready.delete(page)
    }
  }

  settle(): void {
    for (const { bitmap } of this.ready.values()) bitmap.close()
    this.ready.clear()
  }

  async draw(request: DrawRequest): Promise<Drawing | null> {
    const { page, signal } = request
    if (!this.list.pages[page]) return null
    const frame = this.frame(page)
    let image = this.ready.get(page) ?? null
    this.ready.delete(page)
    // The first build does not know the scale yet. Its image is better than
    // nothing, but not than a sharper one of the page as it was before.
    let isInterim = image !== null && !isSameScale(image.scale, request.scale)
    if (image && isInterim && (request.shown?.scale ?? 0) > image.scale) {
      image.bitmap.close()
      image = null
      isInterim = false
    }
    image ??= await this.ask(page, request.scale)
    if (!image) return null

    // The page may have changed since, or belong to another round.
    if (signal.aborted || this.pages[page]?.key !== frame.key) {
      image.bitmap.close()
      return null
    }
    return {
      ...frame,
      element: canvasOf(image.bitmap as ImageBitmap),
      scale: image.scale,
      isInterim,
    }
  }

  /** Asks for all pages that are wanted at the same time in one call. */
  private ask(page: number, scale: number): Promise<PageImage | null> {
    if (this.asked.size === 0) queueMicrotask(() => this.sendAsked())
    return new Promise((resolve) => {
      const group = this.asked.get(scale) ?? []
      this.asked.set(scale, group)
      group.push({ page, resolve })
    })
  }

  private sendAsked(): void {
    const { asked } = this
    this.asked = new Map()
    for (const [scale, group] of asked) {
      const { round, pages } = this.list
      const versions = new Map(
        group.map(({ page }) => [page, pages[page]?.version])
      )
      const answer = this.drawPages
        ? this.drawPages([...versions.keys()], scale)
        : Promise.resolve([])
      void answer
        // The engine stopped or restarts. The next preview says how it goes on.
        .catch(() => [])
        .then((images) => {
          const waiting = new Map(group.map((item) => [item.page, item]))
          for (const image of images) {
            const item = waiting.get(image.page)
            const fits =
              round === this.list.round &&
              versions.get(image.page) === image.version
            if (item && fits) {
              waiting.delete(image.page)
              item.resolve(image)
            } else image.bitmap.close()
          }
          for (const { resolve } of waiting.values()) resolve(null)
        })
    }
  }

  protected partsOfDrawing(list: PageList, { page, drawing }: Reader): Parts[] {
    const isCurrent = drawing && drawing.key === this.pages[page]?.key
    return [
      isCurrent ? rowsOf(drawing.element) : new Set(),
      namesOf(list.pages[page]!),
    ]
  }

  protected partsOfPage(page: Known): Parts[] {
    const image = this.ready.get(page.page)
    return [
      image ? rowsOf(image.bitmap as ImageBitmap) : new Set(),
      namesOf(page),
    ]
  }

  dispose(): void {
    this.settle()
  }
}

/**
 * Places keep their names on whatever page they end up. Not those that hyperref
 * names after the page number, such as "page.12".
 */
const namesOf = (page: Known): Parts =>
  new Set(
    page.destinations
      .map(({ name }) => name)
      .filter((name) => !/^page\./i.test(name))
  )

let small: OffscreenCanvasRenderingContext2D | null = null

/**
 * One number for each row of a small copy of the page that is not empty. The
 * same drawing gives the same numbers, and another page number changes two.
 */
function rowsOf(image: CanvasImageSource & { width: number }): Parts {
  const [width, height] = [96, 192]
  small ??= new OffscreenCanvas(width, height).getContext("2d", {
    willReadFrequently: true,
  })!
  small.drawImage(image, 0, 0, width, height)
  const { data } = small.getImageData(0, 0, width, height)
  const rows = new Set<number>()
  for (let row = 0; row < height; row++) {
    let hash = row
    let isEmpty = true
    const start = row * width * 4
    for (let i = start; i < start + width * 4; i++) {
      if (data[i] !== data[start + (i % 4)]) isEmpty = false
      hash = (Math.imul(hash, 31) + data[i]!) | 0
    }
    if (!isEmpty) rows.add(hash)
  }
  return rows
}

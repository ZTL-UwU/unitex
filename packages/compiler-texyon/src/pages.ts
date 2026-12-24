import type { BitmapPage, PageImage, PageRange } from "@unitex/compiler-api"

import type { CompileResult } from "./engine.ts"

type EnginePages = CompileResult["preview"]["pages"]
type Raster = CompileResult["rasters"][number]

/**
 * What the viewer has, and what it still needs. A page that changes during a
 * compile that is then stopped goes out with the next one.
 */
export class Pages {
  /** The version sent of each page. */
  readonly #sent = new Map<number, number>()
  /** Drawn but not sent. */
  readonly #drawn = new Map<number, Raster>()
  /** An engine counts from 1. No number may come twice, so a new one goes on. */
  #offset = 0
  #highest = 0

  get isEmpty() {
    return this.#sent.size === 0
  }

  startEngine() {
    this.#offset = this.#highest
    for (const { bitmap } of this.#drawn.values()) bitmap.close()
    this.#drawn.clear()
  }

  version(page: { version: number }): number {
    const version = this.#offset + page.version
    this.#highest = Math.max(this.#highest, version)
    return version
  }

  /** Owns the bitmaps from now on. */
  add(rasters: readonly Raster[]) {
    for (const raster of rasters) {
      this.#drawn.get(raster.index)?.bitmap.close()
      this.#drawn.set(raster.index, raster)
    }
  }

  /** Pages in view that go out next and have not been drawn. */
  missingImages(
    pages: EnginePages,
    { first, last }: PageRange,
    scale: number,
    full: boolean
  ): number[] {
    const missing: number[] = []
    for (let i = first; i <= last && i < pages.length; i++) {
      const drawn = this.#drawn.get(i)
      const isDrawn =
        drawn?.version === pages[i]!.version && drawn.scale === scale
      if (!isDrawn && (full || this.#isNew(i, pages[i]!))) missing.push(i)
    }
    return missing
  }

  #isNew(index: number, page: { version: number }) {
    return this.#sent.get(index) !== this.version(page)
  }

  /** Everything the viewer does not have. Whoever gets it owns the bitmaps. */
  take(pages: EnginePages, full: boolean, complete: boolean): BitmapPage[] {
    if (full) this.#sent.clear()
    const taken: BitmapPage[] = []
    pages.forEach((page, index) => {
      if (!this.#isNew(index, page)) return
      const version = this.version(page)
      this.#sent.set(index, version)
      taken.push({
        page: index,
        version,
        width: page.size[0],
        height: page.size[1],
        links: page.links.flatMap<BitmapPage["links"][number]>(
          ({ left, top, right, bottom, uri, destination }) => {
            const x = Math.min(left, right)
            const y = Math.min(top, bottom)
            const width = Math.abs(right - left)
            const height = Math.abs(bottom - top)
            const box = { x, y, width, height }
            if (uri !== null) return [{ box, to: { url: uri } }]
            return destination !== null ? [{ box, to: { destination } }] : []
          }
        ),
        destinations: page.destinations.map(({ name, xBp, yBp }) => ({
          name,
          x: xBp,
          y: yBp,
        })),
        image: this.#takeImage(index, page.version, version),
      })
    })
    if (complete) {
      for (const index of this.#sent.keys()) {
        if (index >= pages.length) this.#sent.delete(index)
      }
    }
    // What is left shows a page that the viewer has already, or an older one.
    for (const { bitmap } of this.#drawn.values()) bitmap.close()
    this.#drawn.clear()
    return taken
  }

  #takeImage(
    index: number,
    engineVersion: number,
    version: number
  ): PageImage | null {
    const raster = this.#drawn.get(index)
    if (raster?.version !== engineVersion) return null
    this.#drawn.delete(index)
    const { scale, bitmap } = raster
    return { page: index, version, scale, bitmap }
  }
}

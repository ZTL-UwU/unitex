import type { Locator, Page } from "@playwright/test"

import { expect, test as base, type OpenSample } from "./sample.ts"

interface PageLocation {
  page: number
  x: number
  y: number
}

/** What `apps/web/src/sample/preview.ts` puts into the page. */
interface SamplePreview {
  preview: {
    show(preview: object): void
    getState(): {
      page: number
      pageCount: number
      zoomFactor: number
      failed: boolean
    }
    setZoom(zoom: number | "width" | "page"): void
    goToPage(page: number): void
    showLocation(box: PageLocation & { width: number; height: number }): void
    dispose(): void
  }
  go(step: "start" | "edit" | "grow" | "insert"): Promise<void>
  clicks: PageLocation[]
  openedLinks: string[]
  fullPreviews: number
  bitmaps: ImageBitmap[]
  drawTime: number
}
declare global {
  var samplePreview: SamplePreview
  /** What `watch` saw. */
  var looks: Set<string>
  /** Hashes the pixels of the drawings in the upper part of the view. */
  var look: (height: number) => string
}

export const kinds = ["svg", "bitmap", "drawn", "typst", "pdf"] as const
export type Kind = (typeof kinds)[number]

export class PreviewPage {
  readonly page: Page
  readonly pages: Locator
  readonly links: Locator

  constructor(page: Page) {
    this.page = page
    this.pages = page.getByRole("group", { name: "Pages", exact: true })
    this.links = this.pages.locator("a")
  }

  /** The element of a page. Counts from 1, as people do. */
  sheet(number: number): Locator {
    return this.pages.getByRole("group", {
      name: `Page ${number}`,
      exact: true,
    })
  }

  /** Waits until everything near the view is drawn, and stays so. */
  async settled(): Promise<void> {
    const stable = () =>
      this.page.evaluate(async () => {
        const snapshot = () => {
          const box = document.querySelector(".preview-pages")
          if (!box) return ""
          const view = box.getBoundingClientRect()
          const sheets = [...box.querySelectorAll("[role=group]")].filter(
            (sheet) => {
              const { top, bottom } = sheet.getBoundingClientRect()
              return bottom > view.top && top < view.bottom
            }
          )
          const drawings = sheets.map((sheet) =>
            sheet.querySelector("canvas, img")
          )
          if (sheets.length === 0 || drawings.includes(null)) return ""
          return `${look(view.height)} ${drawings
            .map((drawing) => (drawing as HTMLCanvasElement).width)
            .join()}`
        }
        // Start comparing as soon as the drawings arrive. Keep the full
        // interval between samples, including the viewer's zoom debounce.
        const before = snapshot()
        if (!before) return false
        await new Promise((done) => setTimeout(done, 250))
        return snapshot() === before
      })
    await expect.poll(stable, { intervals: [25], timeout: 15_000 }).toBe(true)
  }

  async scrollTo(number: number, offset = 0): Promise<void> {
    await this.page.evaluate(
      (page) => samplePreview.preview.goToPage(page),
      number - 1
    )
    if (offset !== 0) {
      await this.pages.evaluate(
        (box, offset) => box.scrollBy(0, offset),
        offset
      )
    }
    await this.settled()
  }

  /** Where a page is on the screen. */
  async box(number: number) {
    return (await this.sheet(number).boundingBox())!
  }
}

export const test = base.extend<{
  openPreview: (kind: Kind, query?: string) => Promise<PreviewPage>
}>({
  openPreview: async ({ page, openSample }, use) => {
    await prepare(page)
    await use((kind, query) => openPreview(openSample, kind, query))
  },
})

async function openPreview(open: OpenSample, kind: Kind, query = "") {
  const page = await open(`main&preview=${kind}&pages=100${query}`)
  const preview = new PreviewPage(page)
  await preview.settled()
  return preview
}

async function prepare(page: Page) {
  await page.addInitScript(() => {
    globalThis.look = (height) => {
      const box = document.querySelector(".preview-pages")!
      const view = box.getBoundingClientRect()
      const canvas = new OffscreenCanvas(view.width, height)
      const context = canvas.getContext("2d", { willReadFrequently: true })!
      for (const element of box.querySelectorAll("canvas, img")) {
        const { x, y, width, height } = element.getBoundingClientRect()
        const image = element as HTMLCanvasElement | HTMLImageElement
        if (image.width === 0) continue
        context.drawImage(image, x - view.x, y - view.y, width, height)
      }
      const { data } = context.getImageData(0, 0, view.width, height)
      let hash = 0
      for (const value of data) hash = (Math.imul(hash, 31) + value) | 0
      return String(hash)
    }
  })
}

export { expect }

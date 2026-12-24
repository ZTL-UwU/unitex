export interface Size {
  width: number
  height: number
}

/** The space around and between the pages, in CSS pixels. */
export const gap = 16
/** The space under the last page, so that it scrolls clear of the controls. */
export const below = 68

/**
 * Where every page is, in CSS pixels. All sides lie on whole device pixels, so
 * that a drawing has exactly as many pixels as its place on the screen, and so
 * that scrolling back by a difference of two layouts is exact.
 */
export class Layout {
  readonly tops: number[] = []
  readonly sizes: Size[] = []
  readonly width: number
  readonly height: number
  /** CSS pixels per point. */
  readonly scale: number
  readonly viewWidth: number
  private readonly round: (length: number) => number

  constructor(
    pages: readonly Size[],
    scale: number,
    viewWidth: number,
    pixelRatio: number
  ) {
    this.scale = scale
    this.viewWidth = viewWidth
    this.round = (length) => Math.round(length * pixelRatio) / pixelRatio
    let top = this.round(gap)
    let widest = 0
    for (const { width, height } of pages) {
      const size = {
        width: Math.max(1 / pixelRatio, this.round(width * scale)),
        height: Math.max(1 / pixelRatio, this.round(height * scale)),
      }
      this.tops.push(top)
      this.sizes.push(size)
      top += size.height + this.round(gap)
      widest = Math.max(widest, size.width)
    }
    this.width = Math.max(viewWidth, widest + 2 * gap)
    if (pages.length > 0) top += this.round(below) - this.round(gap)
    this.height = top
  }

  get count(): number {
    return this.tops.length
  }

  left(page: number): number {
    return this.round((this.width - this.sizes[page]!.width) / 2)
  }

  bottom(page: number): number {
    return this.tops[page]! + this.sizes[page]!.height
  }

  /** The page at this height, or the next one if it is between two. */
  pageAt(y: number): number {
    let low = 0
    let high = this.count - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.bottom(middle) > y) high = middle
      else low = middle + 1
    }
    return low
  }

  /** Pages with some part between the two heights. Null if there is none. */
  pagesBetween(
    top: number,
    bottom: number
  ): { first: number; last: number } | null {
    if (this.count === 0) return null
    const first = this.pageAt(top)
    let last = this.pageAt(bottom)
    if (this.tops[last]! >= bottom) last--
    return last < first || this.bottom(first) <= top ? null : { first, last }
  }

  /** The page that takes the most height between the two. */
  mainPage(top: number, bottom: number): number {
    const range = this.pagesBetween(top, bottom)
    if (!range) return this.count === 0 ? 0 : this.pageAt(top)
    let best = range.first
    let most = 0
    for (let page = range.first; page <= range.last; page++) {
      const height =
        Math.min(bottom, this.bottom(page)) - Math.max(top, this.tops[page]!)
      // Slightly more, so that rounding does not choose between equal ones.
      if (height > most + 1) [best, most] = [page, height]
    }
    return best
  }
}

/** A height in the document that stays right in another layout. */
export interface Place {
  page: number
  /** From the page's top, as far as it is on the page. */
  points: number
  /** The rest, in the space around the page, which does not zoom. */
  pixels: number
}

export function placeAt(layout: Layout, y: number): Place {
  const page = layout.pageAt(y)
  const fromTop = y - layout.tops[page]!
  const onPage = Math.min(Math.max(fromTop, 0), layout.sizes[page]!.height)
  return { page, points: onPage / layout.scale, pixels: fromTop - onPage }
}

export function heightOf(
  layout: Layout,
  { page, points, pixels }: Place
): number {
  return layout.tops[page]! + points * layout.scale + pixels
}

/** For pages that the engine has counted but not sent. */
const a4: Size = { width: 595.28, height: 841.89 }

/** Fills in unknown sizes with that of the page before. */
export function knownSizes(sizes: readonly (Size | undefined)[]): Size[] {
  let last = sizes.find((size) => size !== undefined) ?? a4
  return sizes.map((size) => (last = size ?? last))
}

/**
 * The size that most pages have. Fitting the zoom to it keeps the zoom when a
 * single page changes its size.
 */
export function usualSize(sizes: readonly Size[]): Size {
  const counts = new Map<string, number>()
  let usual = sizes[0] ?? a4
  let most = 0
  for (const size of sizes) {
    const name = `${Math.round(size.width)} ${Math.round(size.height)}`
    const count = (counts.get(name) ?? 0) + 1
    counts.set(name, count)
    if (count > most) [usual, most] = [size, count]
  }
  return usual
}

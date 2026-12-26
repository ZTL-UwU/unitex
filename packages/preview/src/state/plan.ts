import type { Layout } from "./layout.ts"

/**
 * How large drawings may be, in pixels of 4 bytes. One page can have 64 MB, the
 * most that Safari allows a canvas. All pages together can have 256 MB.
 */
export const maxPage = 2 ** 24
export const maxTotal = 2 ** 26
/** The longest side a canvas can have in Chromium. */
export const maxSide = 16_384
/** Something to scroll into around the part in view, if there is memory. */
const margins = [0.25, 0.1, 0]

/** A part of a page, in points, and its drawing's size in pixels. */
export interface Area {
  x: number
  y: number
  width: number
  height: number
  pixelWidth: number
  pixelHeight: number
}

export interface PagePlan {
  /** Pixels per point of the whole page. */
  scale: number
  /** The part in view, if `scale` is too small for the screen. */
  detail?: Area & { scale: number }
}

export interface View {
  left: number
  top: number
  width: number
  height: number
}

/**
 * What to draw, and how sharp. Pages in view come first. The pages around them
 * get what is left of the total and otherwise stay empty until they are in view.
 */
export function planDrawings(
  layout: Layout,
  view: View,
  pages: { first: number; last: number },
  pixelRatio: number,
  /** The kind can draw a part of a page. */
  canDrawParts: boolean
): Map<number, PagePlan> {
  const plan = new Map<number, PagePlan>()
  const ideal = layout.scale * pixelRatio
  const bottom = view.top + view.height
  const visible = layout.pagesBetween(view.top, bottom)
  const middle = view.top + view.height / 2
  const distance = (page: number) =>
    Math.max(layout.tops[page]! - middle, middle - layout.bottom(page))
  const order = Array.from(
    { length: pages.last - pages.first + 1 },
    (_, i) => pages.first + i
  ).sort((a, b) => distance(a) - distance(b))

  let left = maxTotal
  for (const page of order) {
    const { width, height } = layout.sizes[page]!
    const pixels = width * height * pixelRatio ** 2
    const inView =
      visible !== null && page >= visible.first && page <= visible.last
    const allowed = Math.min(maxPage, left)
    if (!inView && Math.min(pixels, maxPage) > allowed) continue

    const shrink = Math.min(
      1,
      Math.sqrt(allowed / pixels),
      maxSide / (Math.max(width, height) * pixelRatio)
    )
    const scale = ideal * shrink
    const entry: PagePlan = { scale }
    left -= pixels * shrink ** 2
    if (inView && shrink < 0.99 && canDrawParts) {
      const detail = margins
        .map((margin) => detailOf(layout, view, page, pixelRatio, margin))
        .find(
          ({ pixelWidth, pixelHeight }) =>
            pixelWidth * pixelHeight <= Math.min(maxPage, left)
        )
      if (detail) {
        entry.detail = { ...detail, scale: ideal }
        left -= detail.pixelWidth * detail.pixelHeight
      }
    }
    plan.set(page, entry)
  }
  return plan
}

/** The part of a page in view, with a margin of so many views on each side. */
function detailOf(
  layout: Layout,
  view: View,
  page: number,
  pixelRatio: number,
  margin: number
): Area {
  const { scale } = layout
  const size = layout.sizes[page]!
  const x = view.left - layout.left(page)
  const y = view.top - layout.tops[page]!
  const snap = (value: number, limit: number) =>
    Math.round(Math.min(Math.max(value, 0), limit) * pixelRatio)
  const x1 = snap(x - view.width * margin, size.width)
  const y1 = snap(y - view.height * margin, size.height)
  const x2 = snap(x + view.width * (1 + margin), size.width)
  const y2 = snap(y + view.height * (1 + margin), size.height)
  const points = (pixels: number) => pixels / pixelRatio / scale
  return {
    x: points(x1),
    y: points(y1),
    width: points(x2 - x1),
    height: points(y2 - y1),
    pixelWidth: Math.max(1, x2 - x1),
    pixelHeight: Math.max(1, y2 - y1),
  }
}

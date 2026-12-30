import type { PageBox } from "@unitex/compiler-api"

import type { Drawing, Overlay } from "../sources/source.ts"
import type { Size } from "../state/layout.ts"
import { type PageLink, safeUrl } from "../state/links.ts"
import { barSpace, type PageMark } from "../state/marks.ts"
import type { Area } from "../state/plan.ts"

/** A drawing of a part of the page, over the drawing of the whole page. */
export interface Detail {
  drawing: Drawing
  area: Area
}

/** How long a mark stays, in milliseconds. The same as in the editor. */
const markTime = 1500

/** One page near the view. It holds what is on the screen, and decides nothing. */
export class PageView {
  readonly element = document.createElement("div")
  drawing: Drawing | undefined
  detail: Detail | undefined
  private readonly drawings = document.createElement("div")
  private readonly marks = document.createElement("div")
  private readonly overlay = document.createElement("div")
  private overlayKey: string | undefined
  private message: HTMLElement | undefined
  /** CSS pixels per point. */
  private scale = 1

  constructor() {
    this.element.setAttribute("role", "group")
    // White in dark mode too, because it stands for paper.
    this.element.className =
      "absolute overflow-hidden bg-white text-black ring-1 ring-black/10 select-none"
    this.overlay.className = "absolute top-0 left-0"
    this.marks.className = "preview-changes"
    // The source beside the pages says the same in words.
    this.marks.ariaHidden = "true"
    this.element.append(this.drawings, this.marks, this.overlay)
  }

  place(left: number, top: number, size: Size, scale: number): void {
    this.scale = scale
    const { style } = this.element
    style.left = `${left}px`
    style.top = `${top}px`
    style.width = `${size.width}px`
    style.height = `${size.height}px`
    style.setProperty("--page-scale", String(scale))
    this.fit(size)
  }

  /** Gives the drawings the page's present size, also those of another scale. */
  private fit(size: Size): void {
    if (this.drawing) {
      const { element, size: points } = this.drawing
      const width = points.width * this.scale
      const height = points.height * this.scale
      // The page's own size is rounded to whole pixels, and so is a drawing. An
      // older drawing of a page with another size keeps its proportions.
      const fitted = (own: number, page: number) =>
        `${Math.abs(own - page) < 1 ? page : own}px`
      for (const { style } of [element, this.overlay]) {
        style.width = fitted(width, size.width)
        style.height = fitted(height, size.height)
      }
    }
    if (this.detail) {
      const { drawing, area } = this.detail
      const { style } = drawing.element
      style.left = `${area.x * this.scale}px`
      style.top = `${area.y * this.scale}px`
      style.width = `${area.width * this.scale}px`
      style.height = `${area.height * this.scale}px`
    }
  }

  /** Replaces what is on the screen in one step, so nothing flashes. */
  show(drawing: Drawing, size: Size, onLinks: (overlay: Overlay) => void) {
    drawing.element.className = "absolute top-0 left-0 max-w-none"
    if (this.drawing) {
      this.drawing.element.replaceWith(drawing.element)
      release(this.drawing)
    } else this.drawings.prepend(drawing.element)
    this.drawing = drawing
    this.fail(null)
    if (this.detail && this.detail.drawing.key !== drawing.key)
      this.hideDetail()
    this.fit(size)

    if (this.overlayKey === drawing.key) return
    this.overlayKey = drawing.key
    void drawing.overlay
      ?.then((overlay) => {
        if (this.overlayKey === drawing.key) onLinks(overlay)
      })
      // Without its text and links, the page can still be read.
      .catch(() => {})
  }

  /** Goes on with the present drawing, under another key. */
  keep(key: string): void {
    if (this.overlayKey === this.drawing?.key) this.overlayKey = key
    if (this.drawing) this.drawing = { ...this.drawing, key }
  }

  showDetail(detail: Detail, size: Size): void {
    this.hideDetail()
    detail.drawing.element.className = "absolute max-w-none"
    this.drawings.append(detail.drawing.element)
    this.detail = detail
    this.fit(size)
  }

  hideDetail(): void {
    if (!this.detail) return
    this.detail.drawing.element.remove()
    release(this.detail.drawing)
    this.detail = undefined
  }

  showOverlay({ links, text }: Overlay, size: Size, labels: OverlayLabels) {
    // `size` is that of the drawing, which the page may not have any more.
    const items = links.flatMap((link) => {
      const element = linkElement(link, size, labels)
      return element ? [element] : []
    })
    if (text) {
      text.className = "preview-text"
      const end = document.createElement("div")
      end.className = "preview-text-end"
      text.append(end)
      items.unshift(text)
    }
    this.overlay.replaceChildren(...items)
  }

  /** Says that the page cannot be drawn, unless an older drawing is there. */
  fail(message: string | null): void {
    this.message?.remove()
    this.message = undefined
    if (!message || this.drawing) return
    this.message = document.createElement("p")
    this.message.className =
      "absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-neutral-600"
    this.message.textContent = message
    this.element.append(this.message)
  }

  /** Marks a place for a moment. A box without a size marks a point. */
  mark({ x, y, width, height }: PageBox): void {
    const mark = document.createElement("div")
    const around = 3
    const [w, h] = [Math.max(width, 8), Math.max(height, 8)]
    mark.className =
      "preview-mark pointer-events-none absolute rounded-sm bg-amber-400/35 ring-1 ring-amber-600/70"
    Object.assign(mark.style, {
      left: `${(x - (w - width) / 2 - around) * this.scale}px`,
      top: `${(y - (h - height) / 2 - around) * this.scale}px`,
      width: `${(w + 2 * around) * this.scale}px`,
      height: `${(h + 2 * around) * this.scale}px`,
    })
    this.element.append(mark)
    setTimeout(() => mark.remove(), markTime)
  }

  /** Shows those that are on this page. */
  showMarks(
    page: number,
    marks: readonly PageMark[],
    active: string | null
  ): void {
    const elements = marks.flatMap(({ id, kind, boxes, bars, people }) => [
      ...boxes
        .filter((box) => box.page === page)
        .map((box) => {
          const element = placed(box, box.width)
          element.dataset.kind = kind
          if (id === active) element.dataset.active = ""
          return element
        }),
      ...(people.length === 0 ? [] : bars)
        .filter((bar) => bar.page === page)
        .map((bar) => {
          const x = Math.max(bar.x - barSpace, 1)
          const element = placed({ ...bar, x }, barSpace - 8)
          element.className = "preview-people"
          element.style.setProperty("--person", `var(--on-${people[0]!.color})`)
          for (const { initials, color } of people.slice(0, 2)) {
            const name = document.createElement("span")
            name.textContent = initials
            name.style.color = `var(--on-${color})`
            element.append(name)
          }
          return element
        }),
    ])
    this.marks.replaceChildren(...elements)
  }

  /** Frees what is drawn. */
  clear(): void {
    this.hideDetail()
    if (this.drawing) release(this.drawing)
    this.drawing?.element.remove()
    this.drawing = undefined
    this.overlay.replaceChildren()
    this.overlayKey = undefined
  }

  remove(): void {
    this.element.remove()
    this.clear()
  }
}

/** An element at a place in points, whatever the zoom. */
function placed(
  { x, y, height }: Omit<PageBox, "page" | "width">,
  width: number
): HTMLElement {
  const element = document.createElement("div")
  const points = (value: number) =>
    `calc(var(--page-scale) * ${value.toFixed(2)}px)`
  Object.assign(element.style, {
    left: points(x),
    top: points(y),
    width: points(width),
    height: points(height),
  })
  return element
}

export interface OverlayLabels {
  /** For a link inside the document. */
  internalLink: string
}

/** The link that an element on a page stands for. */
export const linkOf = new WeakMap<Element, PageLink>()

function linkElement(
  link: PageLink,
  size: Size,
  labels: OverlayLabels
): HTMLElement | null {
  const element = document.createElement("a")
  const { box, to } = link
  if ("url" in to) {
    const url = safeUrl(to.url)
    if (!url) return null
    element.href = url
    element.title = url
    element.setAttribute("aria-label", url)
    element.rel = "noopener noreferrer"
    element.target = "_blank"
  } else {
    element.tabIndex = 0
    element.setAttribute("role", "link")
    element.setAttribute("aria-label", labels.internalLink)
  }
  element.draggable = false
  element.className =
    "absolute cursor-pointer rounded-[2px] outline-none hover:bg-blue-500/10 focus-visible:ring-2 focus-visible:ring-blue-600"
  Object.assign(element.style, {
    left: `${(100 * box.x) / size.width}%`,
    top: `${(100 * box.y) / size.height}%`,
    width: `${(100 * box.width) / size.width}%`,
    height: `${(100 * box.height) / size.height}%`,
  })
  linkOf.set(element, link)
  return element
}

/** Frees the pixels now, and not when the garbage collector comes. */
function release({ element }: Drawing): void {
  if (element instanceof HTMLCanvasElement) element.width = element.height = 0
  else element.removeAttribute("src")
}

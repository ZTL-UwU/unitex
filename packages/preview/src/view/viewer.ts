import type {
  PageBox,
  PageImage,
  PageLocation,
  PageRange,
  Preview,
} from "@unitex/compiler-api"

import { type Drawing, isSameScale, type Source } from "../sources/source.ts"
import {
  gap,
  heightOf,
  knownSizes,
  Layout,
  placeAt,
  type Size,
  usualSize,
} from "../state/layout.ts"
import { type PageLink, safeUrl } from "../state/links.ts"
import { markAt, type PageMark } from "../state/marks.ts"
import type { PageText } from "../state/page-text.ts"
import { closeImages } from "../state/pages.ts"
import { type Area, type PagePlan, planDrawings } from "../state/plan.ts"
import {
  fullSize,
  nextZoom,
  wheelFactor,
  type Zoom,
  zoomFactor,
} from "../state/zoom.ts"
import { english, type PreviewText } from "../text.ts"
import { type Detail, linkOf, PageView } from "./page-view.ts"
import "./viewer.css"

export interface PreviewOptions {
  /**
   * The viewer cannot go on with changes alone, so it needs a full preview. It
   * shows the old pages and ignores everything else until that comes. With the
   * scheduler: detach the viewer and attach it again. A new viewer is empty and
   * does not call this, because attaching it asks for a full preview anyway.
   */
  onNeedFull: () => void
  /** Draws bitmap pages again: the scheduler's `drawPages`. */
  drawPages?: (pages: number[], scale: number) => Promise<PageImage[]>
  /**
   * The pages in view with one more on each side, and the pixels per point that
   * they need: for the scheduler's `setView`. The page on each side shows that
   * a page has moved, when the engine sends the pages in view first.
   */
  onView?: (view: { viewport: PageRange; scale: number }) => void
  /** A click on a page that is neither a link nor a selection. */
  onPageClick?: (location: PageLocation) => void
  /** A click on something from `setMarks`. */
  onMarkClick?: (id: string) => void
  /** Tells what is at the top when the reader scrolls, and nobody else. */
  onScroll?: (top: PageLocation) => void
  /** Only `http`, `https` and `mailto` addresses get here. */
  onOpenLink?: (url: string) => void
  text?: PreviewText
}

export interface PreviewState {
  /** Null until the first preview has arrived. */
  kind: Preview["kind"] | null
  pageCount: number
  /** The page that takes the most space in the view. Counts from 0. */
  page: number
  /** What was chosen. */
  zoom: Zoom
  /** What that makes: 1 is 100%. */
  zoomFactor: number
  /** False if more pages may follow, because the engine is not at the end. */
  complete: boolean
  /** The engine knows that it left something out. */
  incomplete: boolean
  /** Several tries failed. The viewer asks for no more until `retry`. */
  failed: boolean
}

/** One viewer. Put it on the page with `PreviewPages`. */
export interface PreviewController {
  /**
   * Shows the next preview. Pass every one, in order. The viewer then owns the
   * data, and closes the bitmaps.
   */
  show(preview: Preview): void
  /** The same object until something in it changes. */
  getState(): PreviewState
  subscribe(listener: () => void): () => void

  setZoom(zoom: Zoom): void
  zoomIn(): void
  zoomOut(): void
  /** Counts from 0. */
  goToPage(page: number): void
  /**
   * Scrolls there if it is out of view, and marks it for a moment. While the
   * viewer has no size, it waits until it has one.
   */
  showLocation(box: PageBox): void
  /** What is at the top of the view. */
  position(): PageLocation
  /** Brings it to the top, or does so once there are pages. */
  scrollTo(top: PageLocation): void

  /**
   * Marks what changed, until the next call. The chosen one looks the same, and
   * only has `data-active`. The places are those of the preview that is shown.
   */
  setMarks(marks: readonly PageMark[], active: string | null): void
  /** Scrolls there if it is not well in view. */
  reveal(box: PageBox): void
  /**
   * The text on all pages, once the previews so far are shown. Empty if this
   * kind of preview does not tell.
   */
  texts(): Promise<PageText[]>
  /** Starts again after `failed`. */
  retry(): void
  /** Puts the pages into this element. Returns how to take them out. */
  mount(parent: HTMLElement): () => void
  /** Frees everything. */
  dispose(): void
}

export function createPreview(options: PreviewOptions): PreviewController {
  return new Viewer(options)
}

/** Wait this long after the last zoom or resize before drawing sharply. */
const settleTime = 150
/** Failures closer together than this count as one series. */
const failureSpan = 30_000
const maxFailures = 3
/** A click that moves further than this is a drag. In CSS pixels. */
const clickRadius = 4
/** Long enough for the second click of a double click, which selects a word. */
const doubleClickTime = 300

interface Wanted {
  key: string
  /** Says what it is, to not try the same twice. */
  name: string
  scale: number
  /** Missing for the whole page. */
  area?: Area
}
interface Job {
  view: PageView
  abort: AbortController
}

class Viewer implements PreviewController {
  private readonly options: PreviewOptions
  private readonly text: PreviewText
  private readonly listeners = new Set<() => void>()
  private state: PreviewState = {
    kind: null,
    pageCount: 0,
    page: 0,
    zoom: "width",
    zoomFactor: 1,
    complete: true,
    incomplete: false,
    failed: false,
  }

  private readonly scroller = document.createElement("div")
  private readonly content = document.createElement("div")
  private readonly empty = document.createElement("p")
  private readonly resizes = new ResizeObserver(() => this.resized())
  private screen: MediaQueryList | undefined

  private source: Source | null = null
  private readonly queue: Preview[] = []
  private applying: Promise<void> | null = null
  private needsFull = false
  private failures: number[] = []
  private isDisposed = false

  private sizes: Size[] = []
  private layout = new Layout([], fullSize, 0, 1)
  /** The size of the view when it last had one. */
  private view = { width: 0, height: 0 }
  private isHidden = true
  /** Where the view is. The element forgets it while it is hidden. */
  private top = 0
  private left = 0
  private pageViews = new Map<number, PageView>()
  private plan = new Map<number, PagePlan>()
  private readonly jobs = new Set<Job>()
  /** What was tried without a result, so that it is not tried again. */
  private readonly tried = new WeakMap<PageView, string>()
  private readonly retries = new WeakMap<PageView, number>()
  private settling: ReturnType<typeof setTimeout> | undefined
  private sentView = ""
  /** Waits until the viewer has a size, and mostly pages. */
  private pendingScroll: (() => void) | null = null
  private marks: readonly PageMark[] = []
  private activeMark: string | null = null

  constructor(options: PreviewOptions) {
    this.options = options
    this.text = options.text ?? english
    const { scroller, content, empty } = this
    scroller.className =
      "preview-pages relative size-full overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    scroller.tabIndex = 0
    scroller.setAttribute("role", "group")
    scroller.setAttribute("aria-label", this.text.pages)
    content.className = "relative"
    empty.className = "p-6 text-center text-sm text-muted-foreground"
    empty.textContent = this.text.noPages
    empty.hidden = true
    scroller.append(empty, content)
    this.listen()
  }

  getState(): PreviewState {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private setState(changes: Partial<PreviewState>): void {
    const next = { ...this.state, ...changes }
    const names = Object.keys(changes) as (keyof PreviewState)[]
    if (names.every((name) => next[name] === this.state[name])) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  mount(parent: HTMLElement): () => void {
    parent.append(this.scroller)
    this.resizes.observe(this.scroller)
    return () => {
      this.resizes.disconnect()
      this.scroller.remove()
      // The browser forgets the place. The next mount brings it back.
      this.isHidden = true
    }
  }

  dispose(): void {
    this.isDisposed = true
    for (const preview of this.queue.splice(0)) closeImages(preview)
    clearTimeout(this.settling)
    this.screen?.removeEventListener("change", this.rescaled)
    this.resizes.disconnect()
    for (const { abort } of this.jobs) abort.abort()
    for (const page of this.pageViews.values()) page.remove()
    this.pageViews.clear()
    this.source?.dispose()
    this.source = null
    this.scroller.remove()
    this.listeners.clear()
  }

  // Previews

  show(preview: Preview): void {
    if (this.isDisposed) return closeImages(preview)
    // Every PDF is whole, so older ones that still wait are of no use.
    if (preview.kind === "pdf") {
      for (const old of this.queue.splice(0)) closeImages(old)
    }
    this.queue.push(preview)
    this.applying ??= this.applyAll()
  }

  private async applyAll(): Promise<void> {
    while (this.queue.length > 0) await this.apply(this.queue.shift()!)
    this.applying = null
  }

  async texts(): Promise<PageText[]> {
    await this.applying
    return (await this.source?.texts?.()) ?? []
  }

  private async apply(preview: Preview): Promise<void> {
    const isFull = preview.kind === "pdf" || preview.full
    if (!isFull && (this.needsFull || this.source?.kind !== preview.kind)) {
      closeImages(preview)
      return this.askForFull()
    }

    const before = this.source
    let added: Source | undefined
    try {
      const source =
        before?.kind === preview.kind
          ? before
          : (added = await this.makeSource(preview.kind).catch(
              (error: unknown) => {
                closeImages(preview)
                throw error
              }
            ))
      if (this.isDisposed) {
        closeImages(preview)
        return source.dispose()
      }
      const page = this.readerPage()
      const drawing = this.pageViews.get(page)?.drawing
      const { moved } = await source.apply(preview, { page, drawing })
      if (this.isDisposed) return source.dispose()
      if (source !== before) {
        for (const { abort } of this.jobs) abort.abort()
        before?.dispose()
        this.source = source
        // Another source may use the same keys. The old pages stay for now.
        for (const view of this.pageViews.values()) {
          view.keep("")
          view.hideDetail()
          this.tried.delete(view)
        }
      }
      this.needsFull = false
      this.changed(moved)
    } catch (error) {
      if (added !== this.source) added?.dispose()
      if (!this.isDisposed) this.lostTrack(error)
    }
  }

  private async makeSource(kind: Preview["kind"]): Promise<Source> {
    // Each kind loads its code when a document first needs it.
    switch (kind) {
      case "svg-pages":
        return new (await import("../sources/svg.ts")).SvgSource()
      case "bitmap-pages": {
        const { BitmapSource } = await import("../sources/bitmap.ts")
        return new BitmapSource(this.options.drawPages)
      }
      case "drawn-pages":
        return new (await import("../sources/drawn.ts")).DrawnSource()
      case "typst-vector":
        return new (await import("../sources/typst.ts")).TypstSource()
      case "pdf":
        return new (await import("../sources/pdf.ts")).PdfSource()
    }
  }

  private askForFull(): void {
    if (this.needsFull || this.state.failed) return
    this.needsFull = true
    this.options.onNeedFull()
  }

  /** The old pages stay. A document that always fails must not go round. */
  private lostTrack(error: unknown): void {
    console.warn("The preview needs to start again:", error)
    const now = Date.now()
    this.failures = this.failures.filter((time) => now - time < failureSpan)
    this.failures.push(now)
    this.needsFull = false
    if (this.failures.length < maxFailures) return this.askForFull()
    this.needsFull = true
    this.setState({ failed: true })
  }

  retry(): void {
    this.failures = []
    this.needsFull = false
    this.setState({ failed: false })
    this.askForFull()
  }

  /** Shows the source's new state without moving what the reader sees. */
  private changed(moved: number): void {
    const source = this.source!
    const old = this.layout
    // A scroll that has no event yet counts too.
    if (!this.isHidden) this.scrolled()
    const page = this.readerPage()
    const offset = old.count > 0 ? old.tops[page]! - this.top : 0

    if (moved !== 0) {
      // The old drawings go along, or the reader would see another page until
      // the new ones are ready.
      this.pageViews = new Map(
        [...this.pageViews].map(([i, view]) => [i + moved, view])
      )
    }
    this.sizes = knownSizes(source.pages.map(({ size }) => size))
    this.relayout()
    if (old.count > 0 && this.layout.count > 0) {
      const target = Math.min(page + moved, this.layout.count - 1)
      // If the page got so short that nothing of it is left in view, its end.
      const lowest = this.layout.bottom(target) - this.view.height / 2
      this.top = Math.min(
        this.layout.tops[target]! - offset,
        Math.max(lowest, this.layout.tops[target]! - this.view.height / 2)
      )
    }
    this.empty.hidden = this.sizes.length > 0
    this.setState({
      kind: source.kind,
      pageCount: this.sizes.length,
      complete: source.complete,
      incomplete: source.incomplete,
      failed: false,
    })
    this.moved()
    source.settle?.()
    this.scrollAsAsked()
  }

  /** What could not be done before the viewer had a size, or pages. */
  private scrollAsAsked(): void {
    if (this.isHidden || this.layout.count === 0) return
    const scroll = this.pendingScroll
    this.pendingScroll = null
    scroll?.()
  }

  // Layout and scrolling

  private readerPage(): number {
    return this.layout.mainPage(this.top, this.top + this.view.height)
  }

  private relayout(): void {
    const factor = zoomFactor(this.state.zoom, usualSize(this.sizes), this.view)
    this.layout = new Layout(
      this.sizes,
      factor * fullSize,
      this.view.width,
      devicePixelRatio
    )
    const { style } = this.content
    style.width = `${this.layout.width}px`
    style.height = `${this.layout.height}px`
    this.setState({ zoomFactor: factor })
  }

  /** Takes over `top` and `left`, and updates everything that depends on them. */
  private moved(): void {
    const { scroller, layout, view } = this
    if (this.isHidden) return
    const limit = (value: number, max: number) =>
      Math.min(Math.max(value, 0), Math.max(max, 0))
    this.top = limit(this.top, layout.height - view.height)
    this.left = limit(this.left, layout.width - view.width)
    // Setting the present place again would stop a smooth scroll halfway.
    if (Math.abs(scroller.scrollTop - this.top) > 0.1) {
      scroller.scrollTop = this.top
    }
    if (Math.abs(scroller.scrollLeft - this.left) > 0.1) {
      scroller.scrollLeft = this.left
    }
    this.update()
  }

  private scrolled(): void {
    // A hidden element reports 0. Its place is still the one before.
    if (this.isHidden) return
    const { scrollTop, scrollLeft } = this.scroller
    // The browser rounds to device pixels, so our own scrolling comes back
    // slightly different. That is not the reader.
    if (
      Math.abs(scrollTop - this.top) < 1 &&
      Math.abs(scrollLeft - this.left) < 1
    ) {
      return
    }
    this.top = scrollTop
    this.left = scrollLeft
    this.source?.readerMoved?.()
    this.update()
    if (this.layout.count > 0) this.options.onScroll?.(this.position())
  }

  private resized(): void {
    const { clientWidth: width, clientHeight: height } = this.scroller
    const wasHidden = this.isHidden
    this.isHidden = width === 0 || height === 0
    if (this.isHidden) return
    const isSame = width === this.view.width && height === this.view.height
    if (isSame && !wasHidden) return

    this.watchPixelRatio()
    const isFirst = this.view.width === 0
    const place =
      !isFirst && this.layout.count > 0 ? placeAt(this.layout, this.top) : null
    this.view = { width, height }
    this.relayout()
    if (place) {
      this.top = heightOf(this.layout, place)
      this.settle()
    }
    this.moved()
    this.scrollAsAsked()
  }

  /** The window has moved to another screen, or the browser has zoomed. */
  private readonly rescaled = () => {
    this.watchPixelRatio()
    this.rezoom({ x: 0, y: 0 })
  }
  private watchPixelRatio(): void {
    this.screen?.removeEventListener("change", this.rescaled)
    this.screen = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
    this.screen.addEventListener("change", this.rescaled)
  }

  // Zoom

  setZoom(zoom: Zoom): void {
    this.setState({ zoom })
    // A choice from the menu keeps the top, and a step keeps the middle.
    const y = typeof zoom === "number" ? this.view.height / 2 : 0
    this.rezoom({ x: this.view.width / 2, y })
  }

  zoomIn(): void {
    this.setZoom(nextZoom(this.state.zoomFactor, 1))
  }

  zoomOut(): void {
    this.setZoom(nextZoom(this.state.zoomFactor, -1))
  }

  private zoomAround(factor: number, x: number, y: number): void {
    const box = this.scroller.getBoundingClientRect()
    const zoom = zoomFactor(
      this.state.zoomFactor * factor,
      usualSize(this.sizes),
      this.view
    )
    this.setState({ zoom })
    this.rezoom({ x: x - box.left, y: y - box.top })
  }

  /** Applies the zoom and keeps this point of the view where it is. */
  private rezoom({ x, y }: { x: number; y: number }): void {
    if (this.layout.count === 0) return this.relayout()
    const old = this.layout
    const place = placeAt(old, this.top + y)
    const across =
      (this.left + x - old.left(place.page)) / old.sizes[place.page]!.width
    this.relayout()
    this.top = heightOf(this.layout, place) - y
    this.left =
      this.layout.left(place.page) +
      across * this.layout.sizes[place.page]!.width -
      x
    this.moved()
    this.settle()
  }

  /** Until this ends, drawings of another scale are good enough. */
  private settle(): void {
    clearTimeout(this.settling)
    this.settling = setTimeout(() => {
      this.settling = undefined
      this.update()
    }, settleTime)
  }

  // Places

  goToPage(page: number): void {
    if (this.layout.count === 0) return
    const target = Math.min(Math.max(page, 0), this.layout.count - 1)
    this.jump(this.layout.tops[target]! - gap)
  }

  private jump(top: number, left = this.left): void {
    this.top = top
    this.left = left
    this.source?.readerMoved?.()
    this.moved()
  }

  showLocation(box: PageBox): void {
    if (this.isHidden) {
      this.pendingScroll = () => this.showLocation(box)
      return
    }
    if (box.page >= this.layout.count) return
    this.bringIntoView(box)
    this.pageViews.get(box.page)?.mark(box)
  }

  position(): PageLocation {
    if (this.layout.count === 0) return { page: 0, x: 0, y: 0 }
    const { page, points } = placeAt(this.layout, this.top)
    return { page, x: 0, y: points }
  }

  scrollTo(top: PageLocation): void {
    if (this.isHidden || this.layout.count === 0) {
      this.pendingScroll = () => this.scrollTo(top)
      return
    }
    this.pendingScroll = null
    if (top.page >= this.layout.count) return
    const place = { page: top.page, points: top.y, pixels: 0 }
    this.jump(heightOf(this.layout, place))
  }

  setMarks(marks: readonly PageMark[], active: string | null): void {
    this.marks = marks
    this.activeMark = active
    for (const [page, view] of this.pageViews) {
      view.showMarks(page, marks, active)
    }
  }

  reveal(box: PageBox): void {
    if (this.isHidden || this.layout.count === 0) {
      this.pendingScroll = () => this.reveal(box)
      return
    }
    this.pendingScroll = null
    if (box.page < this.layout.count) this.bringIntoView(box)
  }

  private bringIntoView({ page, x, y, width, height }: PageBox): void {
    const { layout, view } = this
    const { scale } = layout
    const top = layout.tops[page]! + y * scale
    const margin = Math.min(48, view.height / 6)
    const isInView =
      top >= this.top + margin &&
      top + height * scale <= this.top + view.height - margin
    const left = layout.left(page) + x * scale
    const isAcross =
      left >= this.left && left + width * scale <= this.left + view.width
    this.jump(
      isInView ? this.top : top - view.height / 3,
      isAcross ? this.left : left - view.width / 3
    )
  }

  // Pages near the view, and their drawings

  private update(): void {
    this.updatePages()
    this.draw()
    this.report()
  }

  /** Gives every page near the view an element, and takes away the others. */
  private updatePages(): void {
    const { layout, view, top } = this
    const near = layout.pagesBetween(top - view.height, top + 2 * view.height)
    for (const [page, element] of this.pageViews) {
      if (near && page >= near.first && page <= near.last) continue
      this.pageViews.delete(page)
      element.remove()
      for (const job of this.jobs) if (job.view === element) job.abort.abort()
    }
    if (!near) {
      this.plan.clear()
      return
    }
    let before: Element | null = null
    for (let page = near.first; page <= near.last; page++) {
      let pageView = this.pageViews.get(page)
      if (!pageView) {
        pageView = new PageView()
        this.pageViews.set(page, pageView)
        pageView.showMarks(page, this.marks, this.activeMark)
      }
      const { element } = pageView
      // In the order of the document, for the keyboard and screen readers.
      if (element.previousElementSibling !== before || !element.isConnected) {
        if (before) before.after(element)
        else this.content.prepend(element)
      }
      before = element
      element.setAttribute("aria-label", this.text.page(page + 1))
      pageView.place(
        layout.left(page),
        layout.tops[page]!,
        layout.sizes[page]!,
        layout.scale
      )
    }
    this.plan = planDrawings(
      layout,
      { left: this.left, top, ...view },
      near,
      devicePixelRatio,
      this.source?.drawsParts ?? false
    )
    // What is not in the plan would be too much memory.
    for (const [page, element] of this.pageViews) {
      const plan = this.plan.get(page)
      if (!plan?.detail) element.hideDetail()
      if (plan || !element.drawing) continue
      element.clear()
      this.tried.delete(element)
    }
  }

  /** Starts as many drawings as the source does at a time, the nearest first. */
  private draw(): void {
    const { source } = this
    if (!source || this.needsFull || this.isHidden) return
    for (const page of this.plan.keys()) {
      if (this.jobs.size >= source.parallel) return
      const view = this.pageViews.get(page)!
      if ([...this.jobs].some((job) => job.view === view)) continue
      const wanted = this.nextDrawing(page, view)
      if (wanted) void this.start(page, view, wanted)
    }
  }

  /** What to draw next for this page. Null if it is as it should be. */
  private nextDrawing(page: number, view: PageView): Wanted | null {
    const { key } = this.source!.pages[page]!
    if (key === null) return null
    const { scale, detail } = this.plan.get(page)!
    const { drawing } = view
    const fits = (shown: Drawing | undefined, scale: number) =>
      shown?.key === key &&
      (shown.scale === undefined ||
        this.settling !== undefined ||
        isSameScale(shown.scale, scale))
    const isNew = (name: string) => this.tried.get(view) !== name

    // The detail goes first, or the page would get blurred for a moment.
    if (drawing && detail && !this.settling) {
      const shown = view.detail
      const name = `${key} ${detail.scale} ${detail.x} ${detail.y}`
      const covers =
        shown !== undefined &&
        fits(shown.drawing, detail.scale) &&
        this.isInDetail(page, shown.area)
      if (!covers && isNew(name)) {
        const { scale, ...area } = detail
        return { key, name, scale, area }
      }
    }
    const name = `${key} ${scale}`
    return !fits(drawing, scale) && isNew(name) ? { key, name, scale } : null
  }

  /** Whether everything of the page that is in view is in this part. */
  private isInDetail(page: number, area: Area): boolean {
    const { layout, view } = this
    const size = this.sizes[page]!
    const x = (this.left - layout.left(page)) / layout.scale
    const y = (this.top - layout.tops[page]!) / layout.scale
    const slack = 1
    return (
      area.x <= Math.max(x, 0) + slack &&
      area.y <= Math.max(y, 0) + slack &&
      area.x + area.width >=
        Math.min(x + view.width / layout.scale, size.width) - slack &&
      area.y + area.height >=
        Math.min(y + view.height / layout.scale, size.height) - slack
    )
  }

  private async start(
    page: number,
    view: PageView,
    { key, name, scale, area }: Wanted
  ): Promise<void> {
    const source = this.source!
    const size = this.sizes[page]!
    const job: Job = { view, abort: new AbortController() }
    this.jobs.add(job)
    this.tried.set(view, name)
    const isGone = () => job.abort.signal.aborted || source !== this.source
    try {
      const drawing = await source.draw({
        page,
        scale,
        area,
        pixelWidth: Math.max(1, Math.round(size.width * scale)),
        pixelHeight: Math.max(1, Math.round(size.height * scale)),
        shown: area ? sameArea(view.detail, area)?.drawing : view.drawing,
        signal: job.abort.signal,
      })
      if (isGone()) discard(drawing)
      else if (drawing === null) this.tryLater(view)
      else {
        this.retries.delete(view)
        this.place(view, drawing, key, area)
        // Only drawing shows whether the browser can read a picture.
        this.setState({ incomplete: source.incomplete })
        // So the drawing that was wanted comes next.
        if (drawing !== "same" && drawing.isInterim) this.tried.delete(view)
      }
    } catch (error) {
      if (isGone()) return
      if (error instanceof Error && error.name === "NeedFull") {
        this.lostTrack(error)
      } else if (source.pages[this.numberOf(view)!]?.key === key) {
        // Otherwise it failed only because a new document has come.
        view.fail(this.text.pageFailed)
      }
    } finally {
      this.jobs.delete(job)
      if (!this.isDisposed) this.draw()
    }
  }

  private place(
    view: PageView,
    drawing: Drawing | "same",
    key: string,
    area: Area | undefined
  ): void {
    const page = this.numberOf(view)!
    const size = this.layout.sizes[page]!
    if (drawing === "same") {
      if (area && view.detail) view.detail.drawing.key = key
      else view.keep(key)
    } else if (area) {
      view.showDetail({ drawing, area }, size)
    } else {
      view.show(drawing, size, (overlay) =>
        view.showOverlay(overlay, drawing.size, {
          internalLink: this.text.link,
        })
      )
    }
  }

  /** The number of a page can change while it is being drawn. */
  private numberOf(view: PageView): number | undefined {
    return [...this.pageViews].find(([, other]) => other === view)?.[0]
  }

  /** The engine is busy with a newer state of the page, or does not answer. */
  private tryLater(view: PageView): void {
    const count = (this.retries.get(view) ?? 0) + 1
    this.retries.set(view, count)
    setTimeout(
      () => {
        this.tried.delete(view)
        if (!this.isDisposed) this.draw()
      },
      Math.min(100 * count, 1000)
    )
  }

  private report(): void {
    const { layout, top, view } = this
    if (layout.count === 0) return
    this.setState({ page: this.readerPage() })
    const visible = layout.pagesBetween(top, top + view.height)
    const scale = this.plan.get(this.state.page)?.scale
    if (!visible || !scale || this.settling) return
    const viewport = {
      first: Math.max(0, visible.first - 1),
      last: Math.min(layout.count - 1, visible.last + 1),
    }
    const name = `${viewport.first} ${viewport.last} ${scale}`
    if (name === this.sentView) return
    this.sentView = name
    this.options.onView?.({ viewport, scale })
  }

  // Input

  private listen(): void {
    const { scroller } = this
    scroller.addEventListener("scroll", () => this.scrolled(), {
      passive: true,
    })
    // Browsers report a pinch on a trackpad as a wheel with Ctrl.
    scroller.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return
        event.preventDefault()
        this.zoomAround(
          wheelFactor(event.deltaY, event.deltaMode),
          event.clientX,
          event.clientY
        )
      },
      { passive: false }
    )
    scroller.addEventListener("keydown", (event) => this.keyPressed(event))
    this.listenToTouch()
    this.listenToClicks()
  }

  private keyPressed(event: KeyboardEvent): void {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) {
      const link = event.target instanceof Element && linkOf.get(event.target)
      if (link && event.key === "Enter") {
        event.preventDefault()
        void this.follow(link)
      }
      return
    }
    if (event.key === "+" || event.key === "=") this.zoomIn()
    else if (event.key === "-") this.zoomOut()
    else if (event.key === "0") this.setZoom("width")
    else return
    event.preventDefault()
  }

  /** Two fingers on a touch screen. */
  private listenToTouch(): void {
    const { scroller } = this
    let distance = 0
    const measure = ([a, b]: Touch[]) => ({
      distance: Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY),
      x: (a!.clientX + b!.clientX) / 2,
      y: (a!.clientY + b!.clientY) / 2,
    })
    scroller.addEventListener(
      "touchmove",
      (event) => {
        if (event.touches.length !== 2) return
        event.preventDefault()
        const now = measure([...event.touches])
        if (distance > 0) {
          this.zoomAround(now.distance / distance, now.x, now.y)
        }
        distance = now.distance
      },
      { passive: false }
    )
    const stop = () => (distance = 0)
    scroller.addEventListener("touchstart", stop, { passive: true })
    scroller.addEventListener("touchend", stop, { passive: true })
  }

  private listenToClicks(): void {
    const { scroller } = this
    let start = { x: 0, y: 0, hadSelection: false }
    let waiting: ReturnType<typeof setTimeout> | undefined
    const hasSelection = () => getSelection()?.isCollapsed === false

    scroller.addEventListener("pointerdown", (event) => {
      clearTimeout(waiting)
      start = {
        x: event.clientX,
        y: event.clientY,
        hadSelection: hasSelection(),
      }
      // Browsers keep the selection when the click is where nothing can be
      // selected, which is most of a page.
      const isText =
        event.target instanceof Element &&
        event.target.matches(".preview-text span")
      if (event.button === 0 && !event.shiftKey && !isText) {
        getSelection()?.removeAllRanges()
      }
      scroller.classList.add("preview-selecting")
      const stop = () => scroller.classList.remove("preview-selecting")
      addEventListener("pointerup", stop, { once: true })
      addEventListener("pointercancel", stop, { once: true })
    })

    if (this.options.onMarkClick) {
      scroller.addEventListener("pointermove", (event) => {
        if (this.marks.length === 0 || event.pointerType === "touch") return
        const location = this.locationAt(event)
        const isOver = location !== null && markAt(this.marks, location)
        scroller.classList.toggle("preview-over-mark", Boolean(isOver))
      })
    }

    const openLink = (event: MouseEvent) => {
      const element = event.target instanceof Element ? event.target : null
      const link = element && linkOf.get(element)
      if (!link) return false
      // The middle button and Ctrl would open the address without asking us.
      event.preventDefault()
      if (event.button !== 2) void this.follow(link)
      return true
    }
    scroller.addEventListener("auxclick", (event) => openLink(event))
    scroller.addEventListener("click", (event) => {
      if (openLink(event)) return
      const { onPageClick, onMarkClick } = this.options
      const hasMoved =
        Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        clickRadius
      if (
        hasMoved ||
        event.detail > 1 ||
        start.hadSelection ||
        hasSelection()
      ) {
        return
      }
      const location = this.locationAt(event)
      if (!location) return
      const mark = onMarkClick && markAt(this.marks, location)
      if (mark) return onMarkClick(mark)
      if (!onPageClick) return
      if (this.source?.hasText) {
        waiting = setTimeout(() => {
          if (!hasSelection()) onPageClick(location)
        }, doubleClickTime)
      } else onPageClick(location)
    })
  }

  private locationAt({ target, clientX, clientY }: MouseEvent) {
    for (const [page, { element }] of this.pageViews) {
      if (!(target instanceof Node) || !element.contains(target)) continue
      const box = element.getBoundingClientRect()
      const { scale } = this.layout
      return {
        page,
        x: (clientX - box.left) / scale,
        y: (clientY - box.top) / scale,
      }
    }
    return null
  }

  private async follow({ to }: PageLink): Promise<void> {
    if ("url" in to) {
      const url = safeUrl(to.url)
      if (url) this.options.onOpenLink?.(url)
      return
    }
    const place = await this.source?.find(to).catch(() => null)
    if (!place || this.isDisposed || place.page >= this.layout.count) return
    const { layout } = this
    const top = layout.tops[place.page]! + Math.max(place.y, 0) * layout.scale
    this.jump(top - gap)
  }
}

/** What is on the screen, if it shows this very part of the page. */
function sameArea(detail: Detail | undefined, area: Area) {
  const names = ["x", "y", "width", "height"] as const
  const isSame = names.every((name) => detail?.area[name] === area[name])
  return isSame ? detail : undefined
}

/** Frees a drawing that nobody will see. */
function discard(drawing: Drawing | "same" | null): void {
  if (drawing && drawing !== "same" && "getContext" in drawing.element) {
    drawing.element.width = 0
  }
}

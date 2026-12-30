import type { PageLocation, Preview } from "@unitex/compiler-api"

import type { Size } from "../state/layout.ts"
import type { PageLink } from "../state/links.ts"
import type { PageText } from "../state/page-text.ts"
import type { Area } from "../state/plan.ts"

/** What one kind of preview needs. The viewer does the rest for all of them. */
export interface Source {
  readonly kind: Preview["kind"]
  readonly pages: readonly SourcePage[]
  readonly complete: boolean
  readonly incomplete: boolean
  /** Can draw a part of a page, for zooms at which a whole one is too large. */
  readonly drawsParts: boolean
  /** Its pages have text to select. */
  readonly hasText: boolean
  /** How many pages to draw at a time. */
  readonly parallel: number

  /**
   * Applies a preview. Calls come one after the other. Rejects with `NeedFull`
   * if only a full preview can help.
   */
  apply(preview: Preview, reader: Reader): Promise<{ moved: number }>
  /** Null if it cannot be drawn just now, so that it is worth trying again. */
  draw(request: DrawRequest): Promise<Drawing | "same" | null>
  /** Closes images of the latest preview that nobody has drawn. */
  settle?(): void
  /** The reader has scrolled, so there is no earlier place to return to. */
  readerMoved?(): void
  /** Where a link leads. Null if that is not on any page. */
  find(
    to: Exclude<PageLink["to"], { url: string }>
  ): Promise<PageLocation | null>
  /** The text on all pages, if it can tell. */
  texts?(): Promise<PageText[]>
  dispose(): void
}

export interface SourcePage {
  /** Changes whenever the page may look different. Null: not there yet. */
  key: string | null
  /** Undefined if not known yet. */
  size: Size | undefined
}

/** The page the reader sees. */
export interface Reader {
  page: number
  /** What is on the screen there. */
  drawing: Drawing | undefined
}

export interface DrawRequest {
  page: number
  /** Pixels per point. */
  scale: number
  area?: Area
  /** The whole page's size in pixels at this scale. */
  pixelWidth: number
  pixelHeight: number
  /** What is on the screen now. It can be as good as a new drawing. */
  shown?: Drawing
  signal: AbortSignal
}

export interface Drawing {
  element: HTMLCanvasElement | HTMLImageElement
  /** The page's `key` that it shows. */
  key: string
  /** The page's size, in points. */
  size: Size
  /** Pixels per point. Not for an image that scales. */
  scale?: number
  /** Drawn before anyone asked, at another scale. Asking again can do better. */
  isInterim?: boolean
  /** Another name for the same look, that outlives `key`. */
  look?: string
  /** What lies over it. Missing for a part of a page. */
  overlay?: Promise<Overlay>
}
export interface Overlay {
  links: readonly PageLink[]
  text?: HTMLElement
}

/** Nobody sees less than this, such as the rounding of a page's size. */
export const isSameScale = (a: number, b: number) => Math.abs(a / b - 1) < 0.002

/** The source has lost its place: it goes on after the next full preview. */
export class NeedFull extends Error {
  override readonly name = "NeedFull"
}

/** Puts a bitmap on a new canvas and closes it. */
export function canvasOf(bitmap: ImageBitmap): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  // Moves the pixels without a copy.
  canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap)
  bitmap.close()
  return canvas
}

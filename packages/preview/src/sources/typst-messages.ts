/** What the page and the worker of the Typst renderer say to each other. */
import type { Size } from "../state/layout.ts"
import type { PageLink } from "../state/links.ts"
import type { PageText } from "../state/page-text.ts"
import type { Area } from "../state/plan.ts"

interface Tasks {
  /** `reader` is the page the reader sees. */
  merge: { full: boolean; data: Uint8Array; reader: number }
  draw: {
    page: number
    /** Pixels per point. */
    scale: number
    area: Area
    /** The area is the whole page. */
    whole: boolean
    /** The look of the drawing on the screen. */
    known: string | undefined
    /** Looks that broke the renderer. */
    broken: string[]
  }
  texts: object
}
export interface Results {
  merge: { sizes: Size[]; moved: number }
  texts: PageText[]
  /** A look is the renderer's own name for what is on a page. */
  draw:
    | { state: "gone" }
    | { state: "same"; look: string }
    | { state: "broken"; look: string }
    | { state: "drawn"; look: string; bitmap: ImageBitmap; links: PageLink[] }
}
export type TaskType = keyof Tasks
export type Task<T extends TaskType> = Tasks[T]

export type ToWorker =
  | { [T in TaskType]: { type: T; id: number } & Tasks[T] }[TaskType]
  | { type: "image"; id: number; bitmap: ImageBitmap | null }

export type FromWorker =
  | { type: "result"; id: number; result: Results[TaskType] }
  | { type: "error"; id: number; error: string }
  /** It now draws this look. */
  | { type: "drawing"; look: string }
  /** Asks the page to draw an SVG image. */
  | { type: "image"; id: number; svg: Uint8Array }

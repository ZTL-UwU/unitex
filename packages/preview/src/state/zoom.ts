import { above, gap, type Size } from "./layout.ts"

/** CSS pixels per big point at 100%. */
export const fullSize = 96 / 72

/** A number is a factor: 1 is 100%. */
export type Zoom = number | "width" | "page"

export const zoomSteps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const
const [min, max] = [0.1, 5]

export const clampZoom = (zoom: number) => Math.min(max, Math.max(min, zoom))

/** The next step up or down, also from a zoom between two steps. */
export function nextZoom(zoom: number, direction: 1 | -1): number {
  const steps = direction > 0 ? zoomSteps : [...zoomSteps].reverse()
  // A zoom that is shown as 100% counts as 100%.
  const next = steps.find((step) => (step - zoom) * direction > 0.005)
  return next ?? clampZoom(zoom)
}

/** The factor that a choice of zoom gives in this space. */
export function zoomFactor(zoom: Zoom, page: Size, view: Size): number {
  if (typeof zoom === "number") return clampZoom(zoom)
  const width = Math.max(1, view.width - 2 * gap) / (page.width * fullSize)
  if (zoom === "width") return clampZoom(width)
  const free = view.height - above - gap
  const height = Math.max(1, free) / (page.height * fullSize)
  return clampZoom(Math.min(width, height))
}

/** How much a turn of the wheel zooms. A trackpad sends many small ones. */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const pixels = deltaMode === 0 ? deltaY : deltaY * 16
  return Math.exp(-Math.min(60, Math.max(-60, pixels)) / 100)
}

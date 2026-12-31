import {
  apply,
  type Matrix,
  type Path,
  pathSteps,
  type Shading,
  type Style,
} from "@unitex/compiler-api/display-list"

/** In whole pixels. `right` and `bottom` are the first ones outside. */
export interface PixelBox {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export const isEmpty = ({ left, top, right, bottom }: PixelBox) =>
  left >= right || top >= bottom

export const common = (a: PixelBox, b: PixelBox): PixelBox => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
})

/** The pixels around these places: x, y, x, y and so on. */
export function pixelsAround(
  matrix: Matrix,
  places: ArrayLike<number>
): PixelBox {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = 0; i < places.length; i += 2) {
    const [x, y] = apply(matrix, places[i]!, places[i + 1]!)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return {
    left: Math.floor(left),
    top: Math.floor(top),
    right: Math.ceil(right),
    bottom: Math.ceil(bottom),
  }
}

export const cornersOf = (box: {
  x: number
  y: number
  width: number
  height: number
}) => {
  const [right, bottom] = [box.x + box.width, box.y + box.height]
  return [box.x, box.y, right, box.y, right, bottom, box.x, bottom]
}

const { moveTo, lineTo, curveTo } = pathSteps

/** The outline for a canvas, and all its places. */
export function outlineOf(steps: Path["path"]): {
  outline: Path2D
  places: number[]
} {
  const outline = new Path2D()
  const places: number[] = []
  for (let i = 0; i < steps.length;) {
    const step = steps[i++]
    if (step === moveTo || step === lineTo) {
      const [x, y] = [steps[i]!, steps[i + 1]!]
      if (step === moveTo) outline.moveTo(x, y)
      else outline.lineTo(x, y)
      places.push(x, y)
      i += 2
    } else if (step === curveTo) {
      const [a, b, c, d] = [
        steps[i]!,
        steps[i + 1]!,
        steps[i + 2]!,
        steps[i + 3]!,
      ]
      const [x, y] = [steps[i + 4]!, steps[i + 5]!]
      outline.bezierCurveTo(a, b, c, d, x, y)
      places.push(a, b, c, d, x, y)
      i += 6
    } else outline.closePath()
  }
  return { outline, places }
}

/**
 * Draws an outline as a line that is at least one pixel wide, as PDF.js does. A
 * browser makes thinner ones fainter instead, until nobody sees them.
 */
export function strokeOutline(
  context: CanvasRenderingContext2D,
  matrix: Matrix,
  outline: Path2D,
  style: Style
): void {
  const [a, b, c, d, e, f] = matrix
  const size = Math.abs(a * d - b * c)
  if (size === 0) return
  context.setTransform(a, b, c, d, e, f)
  context.lineCap = style.lineCap
  context.lineJoin = style.lineJoin
  context.miterLimit = style.miterLimit
  const width = style.lineWidth
  // How many pixels wide the line is where it goes along y, and along x.
  const across = (width * size) / Math.hypot(c, d)
  const down = (width * size) / Math.hypot(a, b)
  const least = Math.min(across, down)
  if (least >= 1 || Math.abs(across - down) < 0.001 * across || width === 0) {
    const thinnest = Math.max(Math.hypot(c, d), Math.hypot(a, b)) / size
    context.lineWidth = Math.max(width, least >= 1 ? 0 : thinnest)
    context.setLineDash(style.dash as number[])
    context.lineDashOffset = style.dashStart
    context.stroke(outline)
    return
  }
  // The transformation makes it too thin in one direction only.
  const [x, y] = [Math.max(1, 1 / across), Math.max(1, 1 / down)]
  const scaled = new Path2D()
  scaled.addPath(outline, new DOMMatrix([1 / x, 0, 0, 1 / y, 0, 0]))
  context.transform(x, 0, 0, y, 0, 0)
  context.lineWidth = width
  const longest = Math.max(x, y)
  context.setLineDash(style.dash.map((length) => length / longest))
  context.lineDashOffset = style.dashStart / longest
  context.stroke(scaled)
}

/** The colours of a shading, for a canvas with the matrix of the shading. */
export function gradientOf(
  context: CanvasRenderingContext2D,
  { from, to, extend, stops }: Shading
): CanvasGradient {
  const [x1, y1, r1] = from as [number, number, number?]
  const [x2, y2, r2] = to as [number, number, number?]
  const gradient =
    r1 === undefined || r2 === undefined
      ? context.createLinearGradient(x1, y1, x2, y2)
      : context.createRadialGradient(x1, y1, r1, x2, y2, r2)
  // A canvas always goes on with the first and the last colour.
  if (!extend[0]) gradient.addColorStop(0, "transparent")
  for (const { at, color } of stops) {
    gradient.addColorStop(at, `rgb(${color.join(" ")})`)
  }
  if (!extend[1]) gradient.addColorStop(1, "transparent")
  return gradient
}

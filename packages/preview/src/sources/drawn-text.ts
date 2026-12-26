import type { TextRow } from "@unitex/compiler-api/display-list"

/** Any font will do, because nobody sees it. It has to be one that is there. */
const family = "sans-serif"
const measured = 100
let context: OffscreenCanvasRenderingContext2D | null = null
const widths = new Map<string, number>()

/** How wide the browser makes a text, in ems. */
function widthOf(text: string): number {
  let width = widths.get(text)
  if (width === undefined) {
    if (!context) {
      context = new OffscreenCanvas(1, 1).getContext("2d")!
      context.font = `${measured}px ${family}`
      context.fontKerning = "none"
    }
    width = context.measureText(text).width / measured
    // Documents repeat most of their words.
    if (widths.size > 20_000) widths.clear()
    widths.set(text, width)
  }
  return width
}

/**
 * Between two rows. Without it, some browsers copy them as one word. As in the
 * text layer of PDF.js, which has the same structure.
 */
function lineBreak(): HTMLElement {
  const element = document.createElement("br")
  element.setAttribute("role", "presentation")
  return element
}

/**
 * The text of a page, invisible and exactly over the drawn one, to select, copy
 * and search. Each row is one element, so that a search finds phrases, and its
 * words are stretched to where they are on the page.
 */
export function textLayer(rows: readonly TextRow[]): HTMLElement {
  const layer = document.createElement("div")
  for (const { x, y, angle, size, words } of rows) {
    const element = document.createElement("span")
    element.className = "preview-row"
    // Only numbers get into the style.
    const { style } = element
    style.left = `calc(var(--page-scale) * ${number(x)}px)`
    style.top = `calc(var(--page-scale) * ${number(y - 0.8 * size)}px)`
    style.fontSize = `calc(var(--page-scale) * ${number(size)}px)`
    if (angle !== 0) style.transform = `rotate(${number(angle)}rad)`

    let end = 0
    for (const [i, word] of words.entries()) {
      const next = words[i + 1]
      const text = next ? `${word.text} ` : word.text
      // Up to the next word, unless that one is above, below or far away.
      const reach =
        next && next.x >= word.x + word.width && next.x - word.x < 50 * size
          ? next.x - word.x
          : word.width + (next ? 0.25 * size : 0)
      const span = document.createElement("span")
      span.textContent = text
      const letters = Array.from(text).length
      const spacing = (reach / size - widthOf(text)) / letters
      span.style.letterSpacing = `${number(spacing)}em`
      if (Math.abs(word.x - end) > 0.01 * size) {
        span.style.marginLeft = `${number((word.x - end) / size)}em`
      }
      element.append(span)
      end = word.x + reach
    }
    layer.append(element, lineBreak())
  }
  return layer
}

/** Without an exponent, which `calc` allows but other parts of CSS do not. */
const number = (value: number) => value.toFixed(4)

/**
 * What to copy instead of the text as it is in the rows: words that TeX divided
 * at the end of a line are whole again.
 */
export const joinWords = (text: string) =>
  text.replace(/(\p{L})[-\u2010]\r?\n(?=\p{Ll})/gu, "$1")

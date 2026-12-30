import type { PageText } from "./page-text.ts"

type Matrix = readonly [number, number, number, number, number, number]
const identity: Matrix = [1, 0, 0, 1, 0, 0]

const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
]

function matrixOf(transform: string): Matrix {
  let matrix = identity
  for (const [, name, list] of transform.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a = 0, b, c = 0, d = 1, e = 0, f = 0] = list!
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
    if (name === "translate") matrix = times(matrix, [1, 0, 0, 1, a, b ?? 0])
    else if (name === "scale") matrix = times(matrix, [a, 0, 0, b ?? a, 0, 0])
    else if (name === "matrix") matrix = times(matrix, [a, b ?? 0, c, d, e, f])
    else if (name === "rotate") {
      const angle = (a * Math.PI) / 180
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
      matrix = times(matrix, [cos, sin, -sin, cos, 0, 0])
    }
  }
  return matrix
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
}
const unescape = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return entities[name] ?? all
    const code = dec ? Number(dec) : Number.parseInt(hex, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

const tags = /<(\/?)([\w:]+)((?:[^<>"]|"[^"]*")*?)(\/?)>/g
const valueOf = (attributes: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1]

/**
 * The text on each page and where it is, from the SVG that typst.ts makes of a
 * document. Every piece is on one line and in one font. The SVG never gets into
 * the page, because the document's author controls parts of it.
 */
export function typstText(svg: string): PageText[] {
  const texts: PageText[] = []
  const stack: { name: string; matrix: Matrix }[] = []
  let page = -1
  let pageMatrix: Matrix = identity
  let box: { matrix: Matrix; y: number; width: number; height: number } | null =
    null
  for (const match of svg.matchAll(tags)) {
    const [, isEnd, name = "", attributes = "", isWhole] = match
    if (isEnd) {
      // The author's own SVG pictures are data: URLs, so all tags are ours.
      while (stack.length > 0 && stack.pop()!.name !== name);
      continue
    }
    const before = stack.at(-1)?.matrix ?? identity
    const matrix = times(
      before,
      matrixOf(valueOf(attributes, "transform") ?? "")
    )
    if (/\bclass="typst-page\b/.test(attributes)) {
      page++
      pageMatrix = matrix
    } else if (name === "foreignObject") {
      const number = (key: string) => Number(valueOf(attributes, key) ?? 0)
      box = {
        matrix,
        y: number("y"),
        width: number("width"),
        height: number("height"),
      }
    } else if (box && /\bclass="tsel"/.test(attributes)) {
      const start = match.index + match[0].length
      const text = unescape(svg.slice(start, svg.indexOf("<", start)))
      const { width, height, y: top } = box
      const [a, b, c, d, e, f] = box.matrix
      const corners = [0, width].flatMap((x) =>
        [top, top + height].map((y) => ({
          x: a * x + c * y + e - pageMatrix[4],
          y: b * x + d * y + f - pageMatrix[5],
        }))
      )
      const xs = corners.map((corner) => corner.x)
      const ys = corners.map((corner) => corner.y)
      const [x, y] = [Math.min(...xs), Math.min(...ys)]
      if (page >= 0 && text.trim() !== "") {
        texts.push({
          page,
          x,
          y,
          width: Math.max(...xs) - x,
          height: Math.max(...ys) - y,
          text,
        })
      }
      box = null
    }
    if (!isWhole) stack.push({ name, matrix })
  }
  return texts
}

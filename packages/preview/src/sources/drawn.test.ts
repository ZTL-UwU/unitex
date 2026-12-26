import type { Preview } from "@unitex/compiler-api"
import { lineRows, readDisplayList } from "@unitex/compiler-api/display-list"
import { afterEach, describe, expect, test } from "vitest"

import { loadSample, type Sample } from "../../samples/drawn/load.ts"
import { DrawnSource } from "./drawn.ts"
import { PdfSource } from "./pdf.ts"
import type { Source } from "./source.ts"

const files = import.meta.glob<string>(
  "../../samples/drawn/*.{bin,fonts,pdf}",
  {
    query: "?url&no-inline",
    import: "default",
    eager: true,
  }
)
const names = Object.keys(files).flatMap(
  (path) => /([^/]+)\.bin$/.exec(path)?.[1] ?? []
)
const load = (name: string) =>
  loadSample(async (ending) => {
    const response = await fetch(
      files[`../../samples/drawn/${name}.${ending}`]!
    )
    return new Uint8Array(await response.arrayBuffer())
  })

const sources: Source[] = []
afterEach(() => {
  for (const source of sources.splice(0)) source.dispose()
})
async function open(source: Source, preview: Preview) {
  sources.push(source)
  await source.apply(preview, { page: 0, drawing: undefined })
  return source
}

/**
 * 400% on a usual screen. Both sides put glyphs on whole pixels in one
 * direction, so the smaller the page, the more that is of what we measure.
 */
const scale = (4 * 96) / 72

async function pixels(source: Source, page: number) {
  const { width, height } = source.pages[page]!.size!
  const drawing = await source.draw({
    page,
    scale,
    pixelWidth: Math.round(width * scale),
    pixelHeight: Math.round(height * scale),
    signal: new AbortController().signal,
  })
  if (!drawing || drawing === "same") throw new Error("Not drawn")
  const canvas = drawing.element as HTMLCanvasElement
  return canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height)
}

interface Box {
  what: string
  x: number
  y: number
  width: number
  height: number
}

/** Where the words of a page are, in points. */
function wordsOf(
  { start }: Sample,
  { parts }: Sample["start"]["pages"][number]
): Box[] {
  const texts = new Map(start.fonts.map(({ key, text }) => [key, text]))
  return parts.flatMap(({ list: data, rows, hidden }) => {
    const list = readDisplayList(data)
    const placed =
      rows ??
      list.lines.flatMap(({ x, baseline: y }, line) =>
        hidden.includes(line) ? [] : [{ line, x, y }]
      )
    return placed.flatMap(({ line: number, x, y }) => {
      const line = list.lines[number]!
      const move = { dx: x - line.x, dy: y - line.baseline }
      return lineRows(list, line, (key) => texts.get(key) ?? {}, move)
        .filter(({ angle }) => angle === 0)
        .flatMap(({ x, y, size, words }) =>
          words.map((word) => ({
            what: word.text,
            x: x + word.x,
            y: y - size,
            width: word.width,
            height: 1.35 * size,
          }))
        )
    })
  })
}

/** The middle of what is not white, in pixels. Null if the box cuts through it. */
function middleOf({ data, width }: ImageData, box: Box) {
  const around = 2
  let [sum, x, y] = [0, 0, 0]
  const [left, top] = [box.x * scale - around, box.y * scale].map(Math.floor)
  const right = left! + Math.ceil(box.width * scale) + 2 * around
  const bottom = top! + Math.ceil(box.height * scale)
  for (let row = Math.max(top!, 0); row < bottom; row++) {
    for (let column = Math.max(left!, 0); column < right; column++) {
      const at = 4 * (row * width + column)
      const ink = 765 - (data[at]! + data[at + 1]! + data[at + 2]!)
      if (ink === 0) continue
      const isEdge =
        row === top ||
        row === bottom - 1 ||
        column === left ||
        column === right - 1
      if (isEdge) return null
      sum += ink
      x += ink * column
      y += ink * row
    }
  }
  return sum === 0 ? null : { x: x / sum, y: y / sum }
}

/**
 * The pixels of `a` whose colour is nowhere in `b` within one pixel of the same
 * place. In between is fine, because edges are blurred.
 */
function strays(a: ImageData, b: ImageData, allowed = 128): string[] {
  const { width, height } = a
  const found: string[] = []
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = 4 * (y * width + x)
      for (let channel = at; channel < at + 3; channel++) {
        const value = a.data[channel]!
        // Nearly always so, and then there is no need to look around.
        if (Math.abs(value - b.data[channel]!) <= allowed) continue
        let [least, most] = [255, 0]
        for (const row of [-width, 0, width]) {
          for (const column of [-1, 0, 1]) {
            const near = b.data[channel + 4 * (row + column)]!
            least = Math.min(least, near)
            most = Math.max(most, near)
          }
        }
        if (value >= least - allowed && value <= most + allowed) continue
        found.push(`${x},${y}`)
        break
      }
    }
  }
  return found
}

async function compare(sample: Sample, isEdited = false) {
  const ours = await open(new DrawnSource(), sample.start)
  const edited = isEdited ? sample.edit! : undefined
  if (edited) await ours.apply(edited, { page: 0, drawing: undefined })
  const pdf = isEdited ? sample.editedPdf! : sample.pdf
  const theirs = await open(new PdfSource(), { kind: "pdf", data: pdf.slice() })
  expect(ours.pages).toHaveLength(theirs.pages.length)
  const pages = sample.start.pages.map(
    (page) => edited?.pages.find((it) => it.page === page.page) ?? page
  )
  const far: { what: string; far: number }[] = []
  for (const page of ours.pages.keys()) {
    const [a, b] = [await pixels(ours, page), await pixels(theirs, page)]
    expect([a.width, a.height]).toEqual([b.width, b.height])
    expect(strays(a, b)).toEqual([])
    expect(strays(b, a)).toEqual([])
    for (const word of wordsOf(sample, pages[page]!)) {
      const [mine, other] = [middleOf(a, word), middleOf(b, word)]
      if (!mine || !other) continue
      const distance = Math.hypot(mine.x - other.x, mine.y - other.y)
      far.push({ what: word.what, far: distance })
    }
  }
  far.sort((a, b) => b.far - a.far)
  expect(far.filter(({ far }) => far >= 1)).toEqual([])
  return far.length
}

describe.each(names)("the sample %s", (name) => {
  test("looks like the PDF, within one pixel", async () => {
    expect(await compare(await load(name))).toBeGreaterThan(3)
  })
})

describe.each(["article", "mixed"])("an edit of %s", (name) => {
  test("looks like the next PDF, within one pixel", async () => {
    expect(await compare(await load(name), true)).toBeGreaterThan(3)
  })
})

test("the comparison sees a difference of two pixels", async () => {
  const sample = await load("lualatex")
  const page = await pixels(await open(new DrawnSource(), sample.start), 0)
  const moved = new ImageData(page.width, page.height)
  moved.data.fill(255)
  moved.data.set(page.data.subarray(0, -8), 8)
  expect(strays(page, page)).toEqual([])
  expect(strays(page, moved).length).toBeGreaterThan(100)
})

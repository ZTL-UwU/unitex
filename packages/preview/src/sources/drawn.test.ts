import type { PageBox, Preview } from "@unitex/compiler-api"
import { lineRows, readDisplayList } from "@unitex/compiler-api/display-list"
import { afterEach, describe, expect, test } from "vitest"

import { fetchSample, sampleNames } from "./drawn-samples.ts"
import type { Sample } from "../../samples/drawn/load.ts"
import { DrawnSource } from "./drawn.ts"
import { PdfSource } from "./pdf.ts"
import type { Source } from "./source.ts"
import type { Area } from "../state/plan.ts"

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

async function pixels(source: Source, page: number, area?: Area) {
  const { width, height } = source.pages[page]!.size!
  const drawing = await source.draw({
    page,
    scale,
    area,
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

const colorAt = ({ data }: ImageData, at: number) =>
  (data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!

/**
 * The middle of what is not paper, in pixels. "cut" if the box cuts through it,
 * and null if there is nothing.
 */
function middleOf(image: ImageData, box: Box) {
  const { data, width } = image
  const around = 2
  const left = Math.max(Math.floor(box.x * scale - around), 0)
  const top = Math.max(Math.floor(box.y * scale), 0)
  const right = left + Math.ceil(box.width * scale) + 2 * around
  const bottom = Math.min(top + Math.ceil(box.height * scale), image.height)
  const counts = new Map<number, number>()
  const each = (visit: (at: number, column: number, row: number) => void) => {
    for (let row = top; row < bottom; row++) {
      for (let column = left; column < right; column++) {
        visit(4 * (row * width + column), column, row)
      }
    }
  }
  each((at) => {
    const color = colorAt(image, at)
    counts.set(color, (counts.get(color) ?? 0) + 1)
  })
  const [paper] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))
  let [sum, x, y, isCut] = [0, 0, 0, false]
  each((at, column, row) => {
    const ink =
      Math.abs(data[at]! - (paper >> 16)) +
      Math.abs(data[at + 1]! - ((paper >> 8) & 255)) +
      Math.abs(data[at + 2]! - (paper & 255))
    // Less is noise, such as in the paper of PDF.js.
    if (ink <= 6) return
    const isEdge =
      row === top ||
      row === bottom - 1 ||
      column === left ||
      column === right - 1
    isCut ||= isEdge
    sum += ink
    x += ink * column
    y += ink * row
  })
  if (sum === 0) return null
  return isCut ? ("cut" as const) : { x: x / sum, y: y / sum }
}

/** How far the colours around a pixel are from each other. */
function contrast({ data, width }: ImageData, channel: number): number {
  let [least, most] = [255, 0]
  for (let row = -2; row <= 2; row++) {
    for (let column = -2; column <= 2; column++) {
      const near = data[channel + 4 * (row * width + column)]!
      least = Math.min(least, near)
      most = Math.max(most, near)
    }
  }
  return most - least
}

/**
 * The pixels of `a` whose colour is nowhere in `b` within one pixel of the same
 * place. Edges are blurred, so half of the contrast around them may be missing.
 * In a flat area, there is no such allowance, however light its colour is.
 */
const noise = 8
function strays(a: ImageData, b: ImageData): string[] {
  const { width, height } = a
  const found: string[] = []
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const at = 4 * (y * width + x)
      for (let channel = at; channel < at + 3; channel++) {
        const value = a.data[channel]!
        // Nearly always so, and then there is no need to look around.
        if (Math.abs(value - b.data[channel]!) <= noise) continue
        let [least, most] = [255, 0]
        for (const row of [-width, 0, width]) {
          for (const column of [-1, 0, 1]) {
            const near = b.data[channel + 4 * (row + column)]!
            least = Math.min(least, near)
            most = Math.max(most, near)
          }
        }
        const far = Math.max(least - value, value - most)
        if (far <= noise) continue
        const edge = Math.max(contrast(a, channel), contrast(b, channel))
        if (far <= noise + edge / 2) continue
        found.push(`${x},${y}`)
        break
      }
    }
  }
  return found
}

/** What is not the same in two drawings of a page. */
function differences(ours: ImageData, pdf: ImageData, words: readonly Box[]) {
  const [onlyOurs, onlyPdf] = [strays(ours, pdf), strays(pdf, ours)]
  const lost: string[] = []
  const far: { what: string; far: number }[] = []
  for (const word of words) {
    const [mine, other] = [middleOf(ours, word), middleOf(pdf, word)]
    if (!mine || !other) {
      if (mine || other) lost.push(word.what)
    } else if (mine !== "cut" && other !== "cut") {
      const distance = Math.hypot(mine.x - other.x, mine.y - other.y)
      far.push({ what: word.what, far: distance })
    }
  }
  return { onlyOurs, onlyPdf, lost, far }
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
    const words = wordsOf(sample, pages[page]!)
    const found = differences(a, b, words)
    expect(found.onlyOurs.slice(0, 9)).toEqual([])
    expect(found.onlyPdf.slice(0, 9)).toEqual([])
    expect(found.lost).toEqual([])
    far.push(...found.far)
  }
  far.sort((a, b) => b.far - a.far)
  expect(far.filter(({ far }) => far >= 1)).toEqual([])
  return far.length
}

describe.each(sampleNames)("the sample %s", (name) => {
  test("looks like the PDF, within one pixel", async () => {
    expect(await compare(await fetchSample(name))).toBeGreaterThan(0)
  })
})

describe.each(["article", "mixed"])("an edit of %s", (name) => {
  test("looks like the next PDF, within one pixel", async () => {
    expect(await compare(await fetchSample(name), true)).toBeGreaterThan(3)
  })
})

describe("the comparison notices", () => {
  const open2 = async (name: string, page: number) => {
    const sample = await fetchSample(name)
    const [ours, pdf] = [
      await open(new DrawnSource(), sample.start),
      await open(new PdfSource(), { kind: "pdf", data: sample.pdf.slice() }),
    ]
    const words = wordsOf(sample, sample.start.pages[page]!)
    return { a: await pixels(ours, page), b: await pixels(pdf, page), words }
  }
  /** As if the viewer did not draw what has such a colour. */
  const without = (
    image: ImageData,
    isLeftOut: (color: number[]) => boolean
  ) => {
    const copy = new ImageData(image.data.slice(), image.width, image.height)
    for (let at = 0; at < copy.data.length; at += 4) {
      if (isLeftOut([...copy.data.subarray(at, at + 3)])) {
        copy.data.fill(255, at, at + 4)
      }
    }
    return copy
  }
  const isLight = (color: number[]) => color.every((value) => value >= 150)

  test("a place that is two pixels off", async () => {
    const { a } = await open2("lualatex", 0)
    const moved = new ImageData(a.width, a.height)
    moved.data.fill(255)
    moved.data.set(a.data.subarray(0, -8), 8)
    expect(strays(a, a)).toEqual([])
    expect(strays(a, moved).length).toBeGreaterThan(100)
  })

  test.each([
    ["a column", 0],
    ["the paper", 1],
  ])("that the light colour of %s is missing", async (_, page) => {
    const { a, b, words } = await open2("look", page)
    const found = differences(without(a, isLight), b, words)
    expect(found.onlyOurs.length).toBeGreaterThan(1000)
    expect(found.onlyPdf.length).toBeGreaterThan(1000)
  })

  test("a word that only one of them has", async () => {
    const { a, b, words } = await open2("text", 0)
    const [word] = words.filter(({ what }) => what === "mountains")
    const empty = new ImageData(a.data.slice(), a.width, a.height)
    const [x, y] = [word!.x * scale - 3, word!.y * scale].map(Math.floor)
    for (let row = 0; row < word!.height * scale; row++) {
      const at = 4 * ((y! + row) * a.width + x!)
      empty.data.fill(255, at, at + 4 * Math.ceil(word!.width * scale + 6))
    }
    expect(differences(a, b, words).lost).toEqual([])
    expect(differences(empty, b, words).lost).toEqual(["mountains"])
    expect(differences(a, empty, words).lost).toEqual(["mountains"])
  })
})

test("a clipped picture comes from the PDF", async () => {
  const { start } = await fetchSample("clip")
  expect(start.pages.map(({ pdf }) => pdf !== null)).toEqual([true, false])
})

describe("covered text is not seen where the canvas ends", () => {
  /** A part of the page that starts and ends at these places in the box. */
  const areaIn = (
    { x, y, width, height }: Omit<PageBox, "page">,
    [x1, y1, x2, y2]: readonly [number, number, number, number]
  ): Area => {
    const [left, top] = [x + x1 * width, y + y1 * height].map(
      (value) => Math.max(Math.round(value * scale), 0) / scale
    )
    const pixelWidth = Math.round((x + x2 * width - left!) * scale)
    const pixelHeight = Math.round((y + y2 * height - top!) * scale)
    const size = { width: pixelWidth / scale, height: pixelHeight / scale }
    return { x: left!, y: top!, ...size, pixelWidth, pixelHeight }
  }
  const colors = (image: ImageData) => {
    const found = new Set<string>()
    for (let at = 0; at < image.data.length; at += 4) {
      found.add([...image.data.subarray(at, at + 3)].join())
    }
    return [...found]
  }

  test.each([0.3, 0.45, 0.8])("after %d of its height", async (end) => {
    const { start, edit } = await fetchSample("mixed")
    const source = await open(new DrawnSource(), start)
    const page = edit!.pages.find(({ pdf }) => pdf)!
    // Without the new text, only the paper is left.
    const empty = { ...edit!, pages: [{ ...page, parts: [] }] }
    await source.apply(empty, { page: 0, drawing: undefined })
    const [box] = page.pdf!.covered
    const area = areaIn(box!, [-0.05, -0.5, 1.05, end])
    expect(colors(await pixels(source, page.page, area))).toEqual([
      "255,255,255",
    ])
  })

  test.each([
    ["left", [0.01, -0.5, 1.2, 1.5]],
    ["right", [-0.05, -0.5, 0.6, 1.5]],
    ["left and right", [0.2, -0.5, 0.8, 1.5]],
    ["any side", [0.2, 0.2, 0.8, 0.7]],
  ] as const)("on the %s, on coloured paper", async (_, part) => {
    const sample = await fetchSample("look")
    const [first, second] = sample.start.pages
    const [line] = wordsOf(sample, second!)
    const box = { x: line!.x - 1, y: line!.y - 1, width: 180, height: 15 }
    const pdf = { page: 1, covered: [box] }
    const source = await open(new DrawnSource(), {
      ...sample.start,
      pdf: sample.pdf,
      pages: [first!, { ...second!, pdf, parts: [] }],
    })
    const seen = colors(await pixels(source, 1, areaIn(box, part)))
    expect(seen).toEqual(["230,230,255"])
  })
})

describe("the reader stays when all pages replace the first ones", () => {
  test.each([
    ["on a cover without text", 0],
    ["on the third page, which has text", 2],
    ["on the third page, which has none", 2, true],
  ])("%s", async (_, page, isEmpty = false) => {
    const { start } = await fetchSample("article")
    const [first] = start.pages
    const without = { ...first!, parts: [] }
    const pages = Array.from({ length: 31 }, (_, page) => ({
      ...(page === 0 || (isEmpty && page === 2) ? without : first!),
      page,
      key: `${page}`,
    }))
    const three = pages.slice(0, 3)
    const early = { ...start, pages: three, pageCount: 3, complete: false }
    const source = await open(new DrawnSource(), early)
    const reader = { page, drawing: undefined }
    // The engine sends the pages in view first.
    const layout = { ...start, pages: [pages[page]!], pageCount: 31 }
    const seen = { ...layout, complete: false }
    expect(await source.apply(seen, reader)).toEqual({ moved: 0 })
    const all = { ...start, pages, pageCount: 31 }
    expect(await source.apply(all, reader)).toEqual({ moved: 0 })
  })
})

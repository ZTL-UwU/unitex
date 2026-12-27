import type { DrawnImage, Preview } from "@unitex/compiler-api"
import { type Item, spPerPoint } from "@unitex/compiler-api/display-list"
import { writeDisplayList } from "@unitex/compiler-api/display-list/write"
import { afterEach, describe, expect, test, vi } from "vitest"

import { fetchSample, sampleNames } from "./drawn-samples.ts"
import { DrawnSource } from "./drawn.ts"
import { Images } from "./images.ts"
import type { Drawing } from "./source.ts"

const reader = { page: 0, drawing: undefined }
const sources: DrawnSource[] = []
async function open(preview: Preview) {
  const source = new DrawnSource()
  sources.push(source)
  await source.apply(preview, reader)
  return source
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const source of sources.splice(0)) source.dispose()
})

const draw = (source: DrawnSource, page = 0) => {
  const { width, height } = source.pages[page]!.size!
  return source.draw({
    page,
    scale: 1,
    pixelWidth: Math.round(width),
    pixelHeight: Math.round(height),
    signal: new AbortController().signal,
  })
}
/** How many pixels are not white. */
function inkOf(drawing: Drawing | null): number {
  const canvas = drawing!.element as HTMLCanvasElement
  const { width, height } = canvas
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height)
  return data.filter((value, i) => i % 4 === 0 && value < 250).length
}

const sp = (points: number) => Math.round(points * spPerPoint)
/** A page of 100 by 100 points with these items. */
function pageOf(
  items: Item[],
  images: DrawnImage[] = []
): Extract<Preview, { kind: "drawn-pages" }> {
  const list = writeDisplayList({
    width: sp(100),
    height: sp(100),
    isPage: true,
    fonts: new Map(),
    images: new Map(),
    flags: [],
    other: items,
    lines: [],
  })
  const uses = images.map(({ id }, index) => ({ index, id, page: 1 }))
  return {
    kind: "drawn-pages",
    full: true,
    complete: true,
    incomplete: false,
    pageCount: 1,
    fonts: [],
    images,
    pages: [
      {
        ...{ page: 0, version: 1, width: 100, height: 100 },
        ...{ links: [], destinations: [], pdf: null },
        parts: [{ list, rows: null, hidden: [], images: uses }],
      },
    ],
  }
}

test("a rule without a width or height is not seen", async () => {
  const rule = (width: number, height: number): Item => ({
    ...{ type: "rule", x: sp(20), y: sp(20) },
    ...{ width: sp(width), height: sp(height) },
  })
  const inkWith = async (...items: Item[]) =>
    inkOf(await draw(await open(pageOf(items))))
  expect(await inkWith(rule(0, 10), rule(10, 0))).toBe(0)
  expect(await inkWith(rule(0.01, 10))).toBeGreaterThan(5)
})

describe("fonts", () => {
  test("stay when a preview is refused", async () => {
    const { start } = await fetchSample("article")
    const source = await open(start)
    const ink = inkOf(await draw(source))
    const count = document.fonts.size
    // One of two pages is missing.
    const broken = { ...start, fonts: start.fonts.slice(0, 1), pageCount: 2 }
    await expect(source.apply(broken, reader)).rejects.toThrow("missing")
    expect(document.fonts.size).toBe(count)
    expect(inkOf(await draw(source))).toBe(ink)
  })

  test("with the same key are not kept twice", async () => {
    const { start } = await fetchSample("lualatex")
    const count = document.fonts.size
    const source = await open({
      ...start,
      fonts: [...start.fonts, ...start.fonts],
    })
    expect(document.fonts.size).toBe(count + start.fonts.length)
    source.dispose()
    expect(document.fonts.size).toBe(count)
  })
})

describe("a page of a PDF", () => {
  test("fails at once if the PDF is broken", async () => {
    const { start } = await fetchSample("mixed")
    const source = await open({ ...start, pdf: new Uint8Array(100) })
    const { page } = start.pages.find(({ pdf }) => pdf)!
    await expect(draw(source, page)).rejects.toThrow()
  })

  test.each([
    ["with a new version", 100],
    ["as it was", undefined],
  ])("does not get the text of another PDF, %s", async (_, version) => {
    const { start } = await fetchSample("mixed")
    const source = await open(start)
    const page = start.pages.find(({ pdf }) => pdf)!
    const textOf = async (drawing: Drawing | null) =>
      (await drawing!.overlay!).text!.textContent
    expect(await textOf(await draw(source, page.page))).toContain("paragraph")
    const { pdf } = await fetchSample("index")
    // The overlay waits for the next task, which comes when we say so.
    const waiting: (() => void)[] = []
    const later = window.setTimeout.bind(window)
    vi.spyOn(window, "setTimeout").mockImplementation(((
      run: () => void,
      time?: number
    ) =>
      time === undefined
        ? waiting.push(run)
        : later(run, time)) as typeof setTimeout)
    const drawing = await draw(source, page.page)
    expect(waiting.length).toBeGreaterThan(0)
    await source.apply(
      {
        ...start,
        ...{ full: false, fonts: [], images: [], pdf },
        pages: version ? [{ ...page, version }] : [],
      },
      reader
    )
    vi.restoreAllMocks()
    for (const run of waiting) run()
    expect(await textOf(drawing)).toBe("")
  })
})

describe("pictures", () => {
  test("that are replaced during a drawing let it start again", async () => {
    const { start } = await fetchSample("look")
    const image = start.images.find(({ type }) => type === "png")!
    const box = { x: 0, y: 0, width: sp(50), height: sp(50) }
    const preview = pageOf([{ type: "image", index: 0, ...box }], [image])
    const source = await open(preview)
    const { get } = Images.prototype
    const spy = vi.spyOn(Images.prototype, "get")
    spy.mockImplementationOnce(async function (this: Images, ...values) {
      const picture = await get.apply(this, values)
      await source.apply({ ...preview, full: false, pages: [] }, reader)
      return picture
    })
    expect(await draw(source)).toBeNull()
    expect(inkOf(await draw(source))).toBeGreaterThan(0)
  })

  test("that hide their size are not decoded", async () => {
    const decode = vi.spyOn(window, "createImageBitmap")
    const png = (width: number, height: number) => {
      const data = new Uint8Array(33)
      const view = new DataView(data.buffer)
      const start = [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height]
      start.forEach((value, i) => view.setUint32(4 * i, value))
      return { id: "a", type: "png", data } as const
    }
    // Its first chunk is an eXIf that looks like a size of 1 by 1.
    const exif = [0, 0, 0, 8, 0x65, 0x58, 0x49, 0x66, 0, 0, 0, 1, 0, 0, 0, 1]
    const { data } = png(60_000, 60_000)
    const late = Uint8Array.from([
      ...data.subarray(0, 8),
      ...[...exif, 0, 0, 0, 0],
      ...data.subarray(8),
    ])
    const jpeg = (...rest: number[]) => {
      const data = Uint8Array.from([0xff, 0xd8, ...rest, ...Array(20).fill(0)])
      return { id: "a", type: "jpeg", data } as const
    }
    const frame = (height: number, width: number) => [
      ...[0xff, 0xc0, 0, 11, 8, height >> 8, height & 255],
      ...[width >> 8, width & 255],
    ]
    const part = { x: 0, y: 0, width: 1, height: 1 }
    const get = (image: DrawnImage) => {
      const images = new Images(() => Promise.reject(new Error("no PDF")))
      images.add(image)
      return images.get("a", 1, { width: 9, height: 9, part })
    }
    for (const image of [
      png(0, 60_000),
      png(60_000, 0),
      { id: "a", type: "png", data: late } as const,
      jpeg(...frame(0, 60_000)),
      // Decoders pass over the first marker, and what seems to be its length.
      jpeg(0xff, 0xd0, 0, 2, ...frame(1, 1)),
    ]) {
      expect(await get(image)).toBeNull()
    }
    expect(decode).not.toHaveBeenCalled()
    await get(png(1, 1))
    await get(jpeg(...frame(1, 1)))
    expect(decode).toHaveBeenCalledTimes(2)
  })
})

test.each(sampleNames)("the sample %s has only its own files", async (name) => {
  const { units, files } = await fetchSample(name)
  const paths = new Set(units.map(({ path }) => path))
  expect([...paths].sort()).toEqual(Object.keys(files).sort())
})

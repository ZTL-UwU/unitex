import type { DrawnImage } from "@unitex/compiler-api"
import {
  type Item,
  type Matrix,
  spPerPoint,
} from "@unitex/compiler-api/display-list"
import { writeDisplayList } from "@unitex/compiler-api/display-list/write"
import { afterEach, describe, expect, test } from "vitest"

import { maxPage } from "../state/plan.ts"
import { placedLines } from "./drawn-lines.ts"
import { fetchSample } from "./drawn-samples.ts"
import { DrawnSource } from "./drawn.ts"
import { imageUses } from "./image-uses.ts"
import { Images, readPng } from "./images.ts"
import { PdfReader } from "./pdf-document.ts"

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const clean of cleanup.splice(0)) clean()
})

const sampleImage = async (type: DrawnImage["type"]) =>
  (await fetchSample("look")).start.images.find((it) => it.type === type)!
const sp = (points: number) => Math.round(points * spPerPoint)

/** A picture of 14 by 7 inches at this scale, and a canvas of 800 by 600. */
const use = (width: number) => ({
  width,
  height: width / 2,
  part: { x: 0.5, y: 0.25, width: 800 / width, height: 1200 / width },
})

describe("a picture from a PDF", () => {
  const open = async () => {
    const reader = new PdfReader()
    const images = new Images(() => Promise.resolve(reader))
    cleanup.push(() => {
      images.clear()
      reader.dispose()
    })
    images.add({ ...(await sampleImage("pdf")), id: "a" })
    return images
  }

  test.each([1000, 4096, 12_000, 24_000, 1_000_000])(
    "%d pixels wide takes no more memory than a page",
    async (width) => {
      const picture = await (await open()).get("a", 1, use(width))
      const { image, part } = picture!
      expect(image.width * image.height).toBeLessThanOrEqual(maxPage)
      // And it is as sharp as it should be.
      expect(image.width / part.width).toBeGreaterThan(0.99 * width)
    }
  )

  test("is smaller than it should be if all of it is to be seen", async () => {
    const part = { x: 0, y: 0, width: 1, height: 1 }
    const huge = { width: 100_000, height: 50_000, part }
    const { image } = (await (await open()).get("a", 1, huge))!
    expect(image.width * image.height).toBeLessThanOrEqual(1.001 * maxPage)
    expect(image.width).toBeGreaterThan(2000)
  })

  test("looks the same when only a part of it is drawn", async () => {
    const image = await sampleImage("pdf")
    const [width, height] = [sp(400), sp(300)]
    const box = { x: sp(20), y: sp(30), width: sp(360), height: sp(200) }
    const list = writeDisplayList({
      width,
      height,
      isPage: true,
      fonts: new Map(),
      images: new Map(),
      flags: [],
      other: [{ type: "image", index: 1, ...box }],
      lines: [],
    })
    const source = new DrawnSource()
    cleanup.push(() => source.dispose())
    const images = [{ index: 1, id: image.id, page: 1 }]
    const page = { page: 0, version: 1, width: 400, height: 300 }
    await source.apply(
      {
        kind: "drawn-pages",
        full: true,
        complete: true,
        incomplete: false,
        pageCount: 1,
        fonts: [],
        images: [image],
        pages: [
          {
            ...page,
            links: [],
            destinations: [],
            pdf: null,
            parts: [{ list, rows: null, hidden: [], images }],
          },
        ],
      },
      { page: 0, drawing: undefined }
    )
    const draw = async (scale: number, isPart: boolean) => {
      // Around the middle, where the picture has most of its lines.
      const place = { x: 150, y: 80, width: 100, height: 100 }
      const drawing = await source.draw({
        page: 0,
        scale,
        ...(isPart && {
          area: {
            ...place,
            pixelWidth: place.width * scale,
            pixelHeight: place.height * scale,
          },
        }),
        pixelWidth: 400 * scale,
        pixelHeight: 300 * scale,
        signal: new AbortController().signal,
      })
      if (!drawing) throw new Error("Not drawn")
      const small = new OffscreenCanvas(200, 200).getContext("2d")!
      small.imageSmoothingQuality = "high"
      const from = isPart
        ? ([0, 0, 100 * scale, 100 * scale] as const)
        : ([150 * scale, 80 * scale, 100 * scale, 100 * scale] as const)
      small.drawImage(drawing.element, ...from, 0, 0, 200, 200)
      return small.getImageData(0, 0, 200, 200).data
    }
    // The picture is 1,440 pixels wide, and then 14,400.
    const [whole, part] = [await draw(4, false), await draw(40, true)]
    let [different, ink] = [0, 0]
    for (const [i, value] of whole.entries()) {
      if (Math.abs(value - part[i]!) > 100) different++
      if (value < 200) ink++
    }
    expect(ink).toBeGreaterThan(500)
    expect(different).toBeLessThan(ink / 50)
  })
})

test("a PNG is not turned as its camera says", async () => {
  const canvas = new OffscreenCanvas(20, 10)
  canvas.getContext("2d")!.fillRect(0, 0, 5, 5)
  const plain = new Uint8Array(
    await (await canvas.convertToBlob()).arrayBuffer()
  )
  // Orientation 6, which is a quarter turn, with the checksum of this chunk.
  const exif = Uint8Array.from([
    ...[0, 0, 0, 26, 0x65, 0x58, 0x49, 0x66],
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1],
    ...[1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0],
    ...[0, 0, 0, 0],
  ])
  new DataView(exif.buffer).setUint32(34, crc(exif.subarray(4, 34)))
  // After the first chunk, which has the size.
  const turned = Uint8Array.from([
    ...plain.subarray(0, 33),
    ...exif,
    ...plain.subarray(33),
  ])
  const { blob, width, height } = readPng(turned)!
  expect([width, height]).toEqual([20, 10])
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plain)
  const bitmap = await createImageBitmap(blob)
  expect([bitmap.width, bitmap.height]).toEqual([20, 10])
})

function crc(bytes: Uint8Array): number {
  let value = 0xffffffff
  for (const byte of bytes) {
    value ^= byte
    for (let i = 0; i < 8; i++) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
    }
  }
  return ~value >>> 0
}

describe("the part of an image that is to be seen", () => {
  const canvas = { width: 100, height: 100 }
  const base: Matrix = [1, 0, 0, 1, 0, 0]
  const image = (x: number, y: number, size: number): Item => ({
    type: "image",
    index: 1,
    ...{ x, y, width: size, height: size },
  })

  test.each<[string, Item[], number[] | undefined]>([
    ["all of it", [image(10, 10, 50)], [0, 0, 1, 1]],
    ["a corner", [image(-100, 50, 200)], [0.5, 0, 0.5, 0.25]],
    ["nothing", [image(200, 0, 50)], undefined],
    ["two places", [image(-50, 0, 100), image(80, 0, 100)], [0, 0, 1, 1]],
    [
      "turned by a quarter",
      [
        { type: "matrix", x: 0, y: 0, matrix: [0, -1, 1, 0] },
        image(50, -100, 100),
      ],
      [0, 0, 0.5, 1],
    ],
  ])("%s", (_, items, expected) => {
    const part = imageUses(items, [], base, canvas).get(1)?.part
    expect(part && [part.x, part.y, part.width, part.height]).toEqual(expected)
  })
})

test("a line that a message names often is drawn once", () => {
  const line = { x: 1, baseline: 2, width: 3, height: 4, depth: 5 }
  const lines = [{ ...line, unit: null, row: 0, items: [] }]
  const list = { lines } as unknown as Parameters<typeof placedLines>[1]
  const rows = Array.from({ length: 1000 }, () => ({ line: 0, x: 11, y: 22 }))
  const part = { list: new Uint8Array(), rows, hidden: [], images: [] }
  expect(placedLines(part, list)).toEqual([{ line: lines[0], dx: 10, dy: 20 }])
})

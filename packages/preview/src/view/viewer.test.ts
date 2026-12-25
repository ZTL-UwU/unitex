import type { PageImage, Preview } from "@unitex/compiler-api"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { createPreview, type PreviewController } from "./viewer.ts"

const [width, height] = [300, 200]
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

let box: HTMLElement
let preview: PreviewController
/** The scales that the viewer asked for, one for each page and time. */
let asked: number[]
/** What the engine makes of a scale. */
let possible: (scale: number) => number
/** The widths of every drawing of page 1 that was on the screen, in pixels. */
let widths: number[]
let watcher: MutationObserver
let version: number
let bitmaps: ImageBitmap[]

beforeEach(() => {
  ;[asked, widths, bitmaps, version] = [[], [], [], 0]
  possible = (scale) => scale
  box = document.createElement("div")
  box.innerHTML = "<style>.preview-pages { height: 600px; overflow: auto }"
  box.style.width = "800px"
  document.body.append(box)
  preview = createPreview({
    onNeedFull: () => {},
    drawPages: async (pages, scale) => {
      asked.push(...pages.map(() => scale))
      const images = pages.map((page) => imageOf(page, possible(scale)))
      await pause(5)
      return images
    },
  })
  watcher = new MutationObserver(() => {
    const shown = canvas(1)?.width
    if (shown && shown !== widths.at(-1)) widths.push(shown)
  })
  watcher.observe(box, { childList: true, subtree: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  watcher.disconnect()
  preview.dispose()
  box.remove()
  // A closed bitmap has no size.
  expect(bitmaps.every((bitmap) => bitmap.width === 0)).toBe(true)
})

function imageOf(page: number, scale: number): PageImage {
  const canvas = new OffscreenCanvas(
    Math.round(width * scale),
    Math.round(height * scale)
  )
  canvas.getContext("2d")!.fillRect(0, 0, 10, 10)
  const bitmap = canvas.transferToImageBitmap()
  bitmaps.push(bitmap)
  return { page, version, scale, bitmap }
}

/** Three pages, which all have an image of this scale. */
function send(scale: number, full = true): void {
  version++
  const pages = [0, 1, 2].map((page) => ({
    page,
    version,
    width,
    height,
    links: [],
    destinations: [],
    image: imageOf(page, scale),
  }))
  preview.show({
    kind: "bitmap-pages",
    full,
    complete: true,
    incomplete: false,
    pageCount: pages.length,
    pages,
  } as Preview)
}

const canvas = (page: number) =>
  box.querySelector<HTMLCanvasElement>(`[aria-label="Page ${page}"] canvas`)

/** Pixels of the drawing for each pixel of the screen. */
function sharpness(page: number): number {
  const element = canvas(page)
  if (!element) return 0
  const { width } = element.getBoundingClientRect()
  return element.width / (width * devicePixelRatio)
}
const isSharp = (page: number) =>
  expect.poll(() => sharpness(page)).toBeCloseTo(1, 2)

test("the first build, which knows no scale, gets sharp by itself", async () => {
  preview.mount(box)
  await pause(50)
  send(1)
  for (const page of [1, 2, 3]) await isSharp(page)
  // Until then, there was something to read.
  expect(widths).toEqual([width, canvas(1)!.width])
  expect(asked).toHaveLength(3)
})

test("a later page of the same build does not get blurred", async () => {
  preview.mount(box)
  await pause(50)
  send(1)
  await isSharp(1)
  for (const full of [false, true]) {
    const count = asked.length
    send(1, full)
    await expect.poll(() => asked.length).toBeGreaterThan(count)
    await pause(50)
    await isSharp(1)
  }
  expect(widths).toEqual([width, canvas(1)!.width])
})

test("a build with the right scale is drawn once", async () => {
  preview.mount(box)
  await pause(50)
  send(1)
  await isSharp(1)
  const count = asked.length
  const before = canvas(1)
  send(asked[0]!, false)
  await expect.poll(() => canvas(1)).not.toBe(before)
  await isSharp(1)
  expect(asked).toHaveLength(count)
})

test("asks once if the engine has only another scale", async () => {
  possible = () => 1.5
  preview.mount(box)
  await pause(50)
  send(1)
  await expect.poll(() => canvas(1)?.width).toBe(1.5 * width)
  await pause(300)
  expect(asked).toHaveLength(3)
})

test("a zoom before the first pages counts", async () => {
  preview.mount(box)
  await pause(50)
  preview.setZoom(1.5)
  send(1)
  await isSharp(1)
  expect(canvas(1)!.width).toBe(Math.round(width * 2 * devicePixelRatio))
})

test("pages that come while the viewer is hidden are sharp later", async () => {
  box.style.display = "none"
  preview.mount(box)
  await pause(50)
  send(1)
  await pause(50)
  box.style.display = ""
  await isSharp(1)
})

test("a screen with other pixels counts, also for the next build", async () => {
  const screen = new EventTarget()
  vi.stubGlobal("matchMedia", () => screen)
  preview.mount(box)
  await pause(50)
  send(1)
  await isSharp(1)
  const before = canvas(1)!.width
  // Browsers cannot be told to send this event.
  vi.stubGlobal("devicePixelRatio", 2 * devicePixelRatio)
  screen.dispatchEvent(new Event("change"))
  await isSharp(1)
  expect(canvas(1)!.width).toBeGreaterThan(1.9 * before)
  // This one began on the old screen.
  send(asked[0]!, false)
  await pause(50)
  await isSharp(1)
})

test("a page that comes into view later is sharp", async () => {
  preview.mount(box)
  await pause(50)
  preview.setZoom(4)
  send(1)
  await isSharp(1)
  preview.goToPage(2)
  await isSharp(3)
})

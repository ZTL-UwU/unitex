import {
  type Form,
  type Item,
  pathSteps,
  type Rgb,
  spPerPoint,
  type Style,
} from "@unitex/compiler-api/display-list"
import { expect, onTestFinished, test, vi } from "vitest"

import { Painter } from "./painter.ts"

const sp = (points: number) => points * spPerPoint
const { moveTo, lineTo, close } = pathSteps
const white: Rgb = [255, 255, 255]
const red: Rgb = [255, 0, 0]
const blue: Rgb = [0, 0, 255]
const yellow: Rgb = [255, 255, 0]

/** Draws on a page of 100 by 100 points, and tells of its colours. */
function paint(other: Item[], lines: Item[][] = [], scale = 1) {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 100 * scale
  const context = canvas.getContext("2d")!
  context.fillStyle = "white"
  context.fillRect(0, 0, canvas.width, canvas.height)
  const list = {
    width: sp(100),
    height: sp(100),
    isPage: true,
    fonts: new Map(),
    images: new Map(),
    flags: [],
    other,
    lines: lines.map((items) => ({
      x: 0,
      baseline: 0,
      width: 0,
      height: 0,
      depth: 0,
      unit: null,
      row: 0,
      items,
    })),
  }
  const base = [scale / spPerPoint, 0, 0, scale / spPerPoint, 0, 0] as const
  const none = { font: () => undefined, image: () => undefined }
  const painter = new Painter(context, base, list, none)
  painter.other()
  for (const line of list.lines) painter.line({ line, dx: 0, dy: 0 })
  return (x: number, y: number) => [
    ...context.getImageData(x * scale, y * scale, 1, 1).data.subarray(0, 3),
  ]
}

const style = (change: Partial<Style>): Item => ({
  type: "style",
  style: change,
})
const box = (x: number, y: number, width: number, height: number) =>
  Float64Array.of(
    moveTo,
    ...[x, y].map(sp),
    lineTo,
    ...[x + width, y].map(sp),
    lineTo,
    ...[x + width, y + height].map(sp),
    lineTo,
    ...[x, y + height].map(sp),
    close
  )
const fill = (...place: [number, number, number, number]): Item => ({
  type: "path",
  path: box(...place),
  fill: "nonzero",
  stroke: false,
  clip: null,
})
const clip = (...place: [number, number, number, number]): Item => ({
  type: "path",
  path: box(...place),
  fill: null,
  stroke: false,
  clip: "nonzero",
})
const rule = (x: number, y: number, width: number, height: number): Item => ({
  type: "rule",
  x: sp(x),
  y: sp(y),
  width: sp(width),
  height: sp(height),
})
const whole = { x: 0, y: 0, width: sp(100), height: sp(100) }
const save: Item = { type: "save" }
const restore: Item = { type: "restore" }

test("a thin rule has the colour of lines, and a thick one that of areas", () => {
  const at = paint([
    style({ fill: red, stroke: blue }),
    rule(10, 10, 50, 1),
    rule(10, 20, 50, 10),
  ])
  expect(at(20, 10)).toEqual(blue)
  expect(at(20, 25)).toEqual(red)
})

test("a hairline is there at any scale", () => {
  const line: Item = {
    type: "path",
    path: Float64Array.of(moveTo, 0, sp(50), lineTo, sp(100), sp(50)),
    fill: null,
    stroke: true,
    clip: null,
  }
  const at = paint([style({ lineWidth: sp(0.01) }), line], [], 0.5)
  const [above, below] = [at(50, 48), at(50, 50)]
  expect(255 - above[0]! + 255 - below[0]!).toBeGreaterThan(200)
})

test("a line without a width is one pixel wide, however it is stretched", () => {
  const line: Item = {
    type: "path",
    path: Float64Array.of(moveTo, 0, 0, lineTo, sp(100), sp(1)),
    fill: null,
    stroke: true,
    clip: null,
  }
  const at = paint([
    save,
    { type: "transform", matrix: [1, 0, 0, 100, 0, 0] },
    style({ lineWidth: 0 }),
    line,
    restore,
  ])
  // From one corner to the other, at 45 degrees.
  for (const x of [20, 50, 80]) {
    let dark = 0
    for (let y = 0; y < 100; y++) dark += (255 - at(x, y)[0]!) / 255
    expect(dark).toBeGreaterThan(0.9)
    expect(dark).toBeLessThan(1.6)
  }
})

test.each([
  ["on its own, each area shows the one before", false, [128, 64, 192]],
  ["in a group, the last one covers the others", true, [128, 128, 255]],
])("half clear: %s", (_, isGroup, middle) => {
  const areas = [style({ fill: red }), fill(10, 10, 40, 40)]
  const over = [style({ fill: blue }), fill(30, 10, 40, 40)]
  const at = isGroup
    ? paint([
        style({ fillAlpha: 0.5 }),
        { type: "group", ...whole, blends: true },
        style({ fillAlpha: 1 }),
        ...areas,
        ...over,
        { type: "groupEnd" },
      ])
    : paint([style({ fillAlpha: 0.5 }), ...areas, ...over])
  expect(at(20, 20)[1]).toBeCloseTo(128, -1)
  expect(at(60, 20)[0]).toBeCloseTo(128, -1)
  for (const [i, value] of at(40, 20).entries()) {
    expect(Math.abs(value - middle[i]!)).toBeLessThanOrEqual(2)
  }
  expect(at(80, 80)).toEqual(white)
})

test("colours mix as the document asks", () => {
  const at = paint([
    style({ fill: [0, 255, 255] }),
    fill(10, 10, 40, 40),
    style({ fill: yellow, blend: "multiply" }),
    fill(30, 10, 40, 40),
  ])
  expect(at(40, 20)).toEqual([0, 255, 0])
  expect(at(60, 20)).toEqual(yellow)
})

test("a gradient covers what the clips leave, until they end", () => {
  const at = paint([
    save,
    clip(20, 20, 60, 60),
    {
      type: "shading",
      shading: {
        from: [sp(20), 0],
        to: [sp(80), 0],
        extend: [true, true],
        stops: [
          { at: 0, color: red },
          { at: 1, color: blue },
        ],
      },
    },
    restore,
    fill(0, 90, 10, 10),
  ])
  expect(at(10, 50)).toEqual(white)
  expect(at(21, 50)[0]).toBeGreaterThan(240)
  expect(at(78, 50)[2]).toBeGreaterThan(240)
  expect(at(50, 50)[0]).toBeCloseTo(128, -1)
  expect(at(5, 95)).toEqual([0, 0, 0])
})

/** Light on its left half, dark on its right half. */
const form: Form = {
  width: sp(100),
  height: sp(50),
  margin: 0,
  items: [style({ fill: white }), fill(0, 0, 50, 50)],
}
const mask: Item = { type: "mask", form, x: 0, y: 0 }

test("a mask lets things through where it is light", () => {
  const at = paint([
    style({ fill: red }),
    save,
    mask,
    fill(0, 0, 100, 100),
    restore,
    fill(90, 90, 10, 10),
  ])
  expect(at(20, 20)).toEqual(red)
  expect(at(70, 20)).toEqual(white)
  expect(at(20, 70)).toEqual(white)
  expect(at(95, 95)).toEqual(red)
})

test("a mask keeps its memory only while something needs it", () => {
  const made: HTMLCanvasElement[] = []
  const create = document.createElement.bind(document)
  const spy = vi.spyOn(document, "createElement").mockImplementation((name) => {
    // The page, a group, what is drawn now, and a mask to come back to.
    const held = made.filter(({ width }) => width > 0).length
    expect(held).toBeLessThanOrEqual(4)
    const element = create(name)
    if (element instanceof HTMLCanvasElement) made.push(element)
    return element
  })
  onTestFinished(() => spy.mockRestore())
  const area = fill(0, 0, 100, 100)
  const group: Item = { type: "group", ...whole, blends: true }
  const at = paint([
    style({ fill: red }),
    ...Array.from({ length: 5 }, () => [save, mask, area, restore]).flat(),
    ...Array.from({ length: 5 }, () => [mask, area]).flat(),
    ...Array.from({ length: 5 }, () => [
      group,
      mask,
      area,
      { type: "groupEnd" } as const,
    ]).flat(),
    // Comes back after the one inside.
    save,
    { ...mask, y: sp(50) },
    area,
    restore,
    area,
  ])
  expect(made.length).toBeGreaterThan(15)
  expect(at(20, 20)).toEqual(red)
  expect(at(70, 20)).toEqual(white)
})

test("a mask that is left open goes on in the lines", () => {
  const at = paint([mask, fill(0, 0, 10, 10)], [[fill(0, 20, 100, 10)]])
  expect(at(5, 5)).toEqual([0, 0, 0])
  expect(at(20, 25)).toEqual([0, 0, 0])
  expect(at(70, 25)).toEqual(white)
})

test("what one line leaves open does not reach the next one", () => {
  const turned: Item = { type: "transform", matrix: [1, 0, 0, 1, sp(50), 0] }
  const at = paint(
    [],
    [
      [save, clip(0, 0, 10, 10), turned, fill(0, 0, 10, 10)],
      [fill(0, 50, 10, 10)],
    ]
  )
  expect(at(55, 5)).toEqual(white)
  expect(at(5, 55)).toEqual([0, 0, 0])
})

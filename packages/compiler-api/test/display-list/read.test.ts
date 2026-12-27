import { describe, expect, test } from "vitest"

import {
  type DisplayList,
  fontsOf,
  isDrawable,
  type Item,
  readColor,
  readDisplayList,
} from "../../src/display-list/index.ts"
import { writeDisplayList } from "../../src/display-list/write.ts"
import { font, line, page, points, write } from "./lists.ts"

const color = (command: "push" | "pop", data: string): Item => ({
  type: "color",
  stack: 0,
  command,
  data,
})

const everything: DisplayList = page({
  fonts: new Map([
    [1, font()],
    [2, font({ filename: "", subfont: 0, name: "cmr10", slant: 200 })],
  ]),
  images: new Map([[3, { file: "assets/größe.png", page: 1 }]]),
  flags: ["pdf_literal"],
  other: [write("head", 20, 10)],
  lines: [
    line(
      [
        color("push", "1 0 0 rg"),
        { ...write("Hi", 20, 50, { id: 2 }), expansion: -15 } as Item,
        color("pop", ""),
        { type: "save" },
        { type: "matrix", x: 5, y: 6, matrix: [0.5, 0, -1, 2] },
        { type: "image", index: 3, x: 1, y: -2, width: 3, height: 4 },
        { type: "restore" },
        { type: "rule", x: -1, y: 2, width: 3, height: 0 },
      ],
      50,
      { unit: 12, row: 2 }
    ),
  ],
})

test("reads what it has written", () => {
  expect(readDisplayList(writeDisplayList(everything))).toEqual(everything)
  const box = page({ isPage: false })
  const { isPage, width } = readDisplayList(writeDisplayList(box))
  expect([isPage, width]).toEqual([false, box.width])
})

test("leaves out fonts that no glyph has, as virtual fonts", () => {
  const list = readDisplayList(
    writeDisplayList(page({ ...everything, lines: [] }))
  )
  expect([...list.fonts.keys()]).toEqual([1])
  expect([...fontsOf(everything).keys()]).toEqual(["a.otf#1", "tfm:cmr10"])
})

test("fonts without a name show nothing, or need the PDF", () => {
  const nameless = font({ size: 0, filename: "", name: "" })
  const withFont = (id: number) =>
    readDisplayList(
      writeDisplayList(
        page({
          fonts: new Map([
            [1, font()],
            [id, nameless],
          ]),
          lines: [line([write("a", 0, 0), write("b", 9, 0, { id })], 50)],
        })
      )
    )
  // TeX's \nullfont.
  expect(withFont(0).lines[0]!.items).toEqual([write("a", 0, 0)])
  expect(isDrawable(withFont(0))).toBe(true)
  expect(isDrawable(withFont(2))).toBe(false)
})

describe("a list that is not well formed is refused", () => {
  const good = writeDisplayList(everything)
  const change = (make: (view: DataView, bytes: Uint8Array) => void) => {
    const bytes = good.slice()
    make(new DataView(bytes.buffer), bytes)
    return bytes
  }

  test("cut off at any place", () => {
    for (let length = 0; length < good.length; length++) {
      const bytes = good.slice(0, length)
      expect(() => readDisplayList(bytes)).toThrow(TypeError)
      // Also if it says that this is all.
      if (length < 16) continue
      new DataView(bytes.buffer).setUint32(8, length, true)
      expect(() => readDisplayList(bytes)).toThrow(TypeError)
    }
  })

  test("with any other byte, or it is still a list of numbers", () => {
    for (let at = 0; at < good.length; at++) {
      for (const value of [0, 0x7f, 0xff]) {
        const bytes = change((_, bytes) => (bytes[at] = value))
        let list: DisplayList
        try {
          list = readDisplayList(bytes)
        } catch (error) {
          expect(error).toBeInstanceOf(TypeError)
          continue
        }
        const items = [list.other, ...list.lines.map(({ items }) => items)]
        for (const item of items.flat()) {
          if (item.type === "glyphs") {
            expect(list.fonts.has(item.font)).toBe(true)
            expect(item.glyphs.length % 4).toBe(0)
          }
        }
        expect(Number.isFinite(list.width * list.height)).toBe(true)
      }
    }
  })

  test.each<[string, (view: DataView, bytes: Uint8Array) => void]>([
    ["with another start", (view) => view.setUint32(0, 1)],
    ["with more glyphs than bytes", (view) => view.setUint32(33, 1e9, true)],
    ["with a record that is too long", (view) => view.setUint32(17, 1e9, true)],
  ])("%s", (_, make) => {
    expect(() => readDisplayList(change(make))).toThrow(TypeError)
  })

  test("with more than a page can have", () => {
    const many = (count: number, item: Item) =>
      writeDisplayList(
        page({ other: Array.from({ length: count }, () => item) })
      )
    expect(() => readDisplayList(many(25_000, { type: "save" }))).toThrow(
      "records"
    )
    const text = write("a".repeat(100), 0, 0)
    expect(() => readDisplayList(many(700, text))).toThrow("size")
    const box = { x: 0, y: 0, width: 1, height: 1 }
    const image = { type: "image", index: 1, ...box } as const
    expect(() => readDisplayList(many(101, image))).toThrow("images")
    const lines = Array.from({ length: 3001 }, () => line([], 0))
    expect(() => readDisplayList(writeDisplayList(page({ lines })))).toThrow(
      "lines"
    )
  })

  test("with glyphs of a font that is not there", () => {
    const list = page({ other: [write("a", 0, 0, { id: 9 })] })
    expect(() => readDisplayList(writeDisplayList(list))).toThrow("font")
  })
})

test("reads the colours that TeX writes", () => {
  expect(readColor("1 0 0 rg 1 0 0 RG")).toEqual([255, 0, 0])
  expect(readColor(" .5 g 0.5 G ")).toEqual([128, 128, 128])
  expect(readColor("0 0 0 1 k")).toEqual([44, 46, 53])
  expect(readColor("7 -1 0 rg")).toEqual([255, 0, 0])
  for (const other of [
    "",
    "1 0 rg",
    "/GS1 gs",
    "1 0 0 rg /P scn",
    "1e9 g",
    "NaN g",
    "1 0 0 rg 5",
    "1 0 0 rg /GS1 G",
    "1 0 0 rg 1 2 3 4 5 RG",
    "red",
  ]) {
    expect(readColor(other), other).toBeNull()
  }
})

test("says whether a list has everything that there is to see", () => {
  const withItem = (item: Item) => page({ lines: [line([item], 50)] })
  expect(isDrawable(withItem(write("a", 0, 0)))).toBe(true)
  expect(isDrawable(withItem(color("push", "1 g")))).toBe(true)
  expect(isDrawable(withItem(color("push", "/GS1 gs")))).toBe(false)
  expect(isDrawable(withItem({ type: "unknown", what: "literal" }))).toBe(false)
  expect(isDrawable(page({ flags: ["pdf_literal"] }))).toBe(false)
  const bold = font({ name: "A:embolden=2" })
  expect(isDrawable(page({ fonts: new Map([[1, bold]]) }))).toBe(false)
})

test("a matrix around lines needs the PDF", () => {
  const list = page({
    other: [{ type: "save" }],
    lines: [line([write("a", 20, 50)], 50)],
  })
  expect(isDrawable(readDisplayList(writeDisplayList(list)))).toBe(false)
})

test("sizes are in points of the page", () => {
  expect(points(72)).toBe(Math.round(72.27 * 65536))
})

test("matrices that enlarge too much need the PDF", () => {
  const withMatrices = (...factors: (number | bigint)[]) =>
    readDisplayList(
      writeDisplayList(
        page({
          lines: [
            line(
              factors.map((factor) => ({
                type: "matrix",
                x: 1,
                y: 1,
                // Written with all of its digits.
                matrix: [factor as number, 0, 0, 1],
              })),
              50
            ),
          ],
        })
      )
    )
  expect(isDrawable(withMatrices(100, 100))).toBe(true)
  for (const list of [
    withMatrices(10n ** 400n),
    withMatrices(-(10n ** 400n)),
    withMatrices(2_000_000),
    withMatrices(...Array<number>(400).fill(1000)),
  ]) {
    expect(isDrawable(list)).toBe(false)
    const { items } = list.lines[0]!
    const numbers = items.flatMap((item) =>
      item.type === "matrix" ? item.matrix : []
    )
    expect(numbers.every((number) => Number.isFinite(number))).toBe(true)
  }
  expect(readColor(`${10n ** 400n} g`)).toBeNull()
})

describe("a list that is made to take long is read quickly", () => {
  const timeOf = (list: DisplayList) => {
    const bytes = writeDisplayList(list)
    const start = Date.now()
    isDrawable(readDisplayList(bytes))
    return Date.now() - start
  }
  // Each takes a few milliseconds, and once took from one to several seconds.
  const enough = 250

  test("with many fonts without a name", () => {
    const nameless = font({ size: 0, filename: "", name: "" })
    const ids = Array.from({ length: 10_000 }, (_, id) => id)
    const empty = { type: "glyphs", baseline: 0, expansion: 0 } as const
    const glyphs = new Int32Array()
    const items = ids.map((id): Item => ({ ...empty, font: id, glyphs }))
    const fonts = new Map(ids.map((id) => [id, nameless]))
    expect(timeOf(page({ fonts, other: items }))).toBeLessThan(enough)
  })

  test("with long numbers that are none", () => {
    const data = `${"1".repeat(4000)}x` as unknown as number
    const items = Array.from({ length: 250 }, (): Item => ({
      type: "matrix",
      x: 0,
      y: 0,
      matrix: [data, 0, 0, 1],
    }))
    expect(timeOf(page({ other: items }))).toBeLessThan(enough)
  })
})

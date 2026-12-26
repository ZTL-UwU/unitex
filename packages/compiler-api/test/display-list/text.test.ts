import { expect, test } from "vitest"

import {
  type GlyphTexts,
  type Item,
  lineRows,
  textRows,
} from "../../src/display-list/index.ts"
import { textOfName } from "../../src/display-list/glyph-names.ts"
import { font, line, page, points, write } from "./lists.ts"

const none: GlyphTexts = () => ({})
const wordsOf = (items: Item[], texts = none, list = page()) =>
  textRows(list, items, texts).map(({ words }) => words.map((w) => w.text))

const glyphs = (id: number, ...values: [number, number, number, number][]) =>
  ({
    type: "glyphs",
    font: id,
    baseline: points(50),
    expansion: 0,
    glyphs: Int32Array.from(
      values.flatMap(([char, glyph, x, width]) => [
        char,
        glyph,
        points(x),
        points(width),
      ])
    ),
  }) as Item

test("finds words by their gaps, and where they are", () => {
  const [row, ...more] = textRows(page(), [write("two words", 20, 50)], none)
  expect(more).toEqual([])
  expect(row).toMatchObject({ angle: 0, size: expect.closeTo(10, 3) })
  expect([row!.x, row!.y]).toEqual([
    expect.closeTo(20, 3),
    expect.closeTo(50, 3),
  ])
  expect(row!.words).toEqual([
    { text: "two", x: 0, width: expect.closeTo(15, 3) },
    { text: "words", x: expect.closeTo(20, 3), width: expect.closeTo(25, 3) },
  ])
})

test("ligatures and letters of formulas are plain letters", () => {
  expect(wordsOf([write("eﬃcient 𝑥𝐀", 20, 50)])).toEqual([["efficient", "xA"]])
})

test("glyphs of no character have the text that the font gives", () => {
  const meanings: Record<string, Record<string, string>> = {
    "a.otf#1": { 3: "ct", 5: "" },
    "tfm:cmr10": { 66: "A", 13: "fi" },
  }
  const texts: GlyphTexts = (key) => meanings[key]!
  const list = page({
    fonts: new Map([
      [1, font()],
      [2, font({ filename: "", name: "cmr10" })],
    ]),
  })
  const items = [
    glyphs(1, [0xe000, 3, 20, 5], [0xf1234, 4, 25, 5], [0, 5, 30, 5]),
    // Characters are places in an old font, whatever they look like.
    glyphs(2, [65, -1, 35, 5], [12, -1, 40, 5], [200, -1, 45, 5]),
  ]
  expect(wordsOf(items, texts, list)).toEqual([["ct", "Afi"]])
})

test("an accent over a letter joins it", () => {
  const items = [
    glyphs(1, [0xb4, 1, 20, 5], [0x65, 2, 20, 5], [0x74, 3, 25, 5]),
  ]
  expect(wordsOf(items)).toEqual([["ét"]])
  // An accent alone stays what it is.
  expect(wordsOf([glyphs(1, [0x5e, 1, 20, 5])])).toEqual([["^"]])
})

test("symbols that TeX puts together are one character", () => {
  const texts = () => ({ 1: "\u0338", 2: "=", 3: "↦", 4: "→" })
  const symbols = [1, 2, 3, 4].map(
    (glyph, i): [number, number, number, number] => [
      0,
      glyph,
      20 + 10 * Math.floor(i / 2),
      glyph % 2 === 1 ? 0 : 8,
    ]
  )
  expect(wordsOf([glyphs(1, ...symbols)], texts)).toEqual([["≠", "↦"]])
})

test("a fraction is in the row of its line, and another line is not", () => {
  const items = [
    write("is", 20, 50),
    write("1", 36, 46, { size: 7 }),
    write("2", 36, 55, { size: 7 }),
    write("here", 46, 50),
  ]
  const rows = lineRows(page(), line(items, 50), none)
  expect(rows).toHaveLength(1)
  expect(rows[0]!.words.map(({ text }) => text).join(" ")).toBe("is 1 2 here")
  expect(rows[0]!.y).toBeCloseTo(50, 3)
  expect(wordsOf([write("a", 20, 50), write("b", 20, 80)])).toEqual([
    ["a"],
    ["b"],
  ])
})

test("turned text is a row of its own, with its angle", () => {
  const rows = textRows(
    page(),
    [
      write("flat", 20, 50),
      { type: "save" },
      { type: "matrix", x: points(60), y: points(50), matrix: [0, 1, -1, 0] },
      write("up", 60, 50),
      { type: "restore" },
      write("flat", 80, 50),
    ],
    none
  )
  expect(rows.map(({ angle }) => angle)).toEqual([
    0,
    expect.closeTo(-Math.PI / 2, 5),
    0,
  ])
  expect(rows[1]!.words[0]).toMatchObject({
    text: "up",
    width: expect.closeTo(10, 3),
  })
})

test("moves the rows of a line that is somewhere else now", () => {
  const items = [write("a", 20, 50)]
  const move = { dx: points(5), dy: points(-7) }
  const [row] = lineRows(page(), line(items, 50), none, move)
  expect([row!.x, row!.y]).toEqual([
    expect.closeTo(25, 3),
    expect.closeTo(43, 3),
  ])
})

test("knows what names of glyphs mean", () => {
  const known = {
    a: "a",
    f_f_i: "ffi",
    "f_i.sc": "fi",
    "a.sc": "a",
    eacute: "é",
    Scommaaccent: "Ș",
    uni0041: "A",
    uni00410042: "AB",
    u1D465: "𝑥",
    afii10017: "А",
    summationdisplay: "∑",
    parenleftbigg: "(",
    alpha: "α",
    g123: "",
    uniD800: "",
    bracelefttp: "{",
    braceleftbt: "",
    ".notdef": "",
    constructor: "",
  }
  const found = Object.keys(known).map((name) => [name, textOfName(name)])
  expect(Object.fromEntries(found)).toEqual(known)
})

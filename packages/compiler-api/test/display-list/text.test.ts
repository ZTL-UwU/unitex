import { describe, expect, test } from "vitest"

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

test.each([
  ["over a letter without its dot", [0xb4, 0x131], "í"],
  ["over a j without its dot", [0x2c6, 0x237], "ĵ"],
  ["over each other, the upper one first", [0xb4, 0x5e, 0x61], "ấ"],
  ["after their letter", [0x65, 0x301], "é"],
  ["after their letter, several", [0x61, 0x302, 0x301], "ấ"],
])("accents %s join it", (_, characters, letter) => {
  const over = characters.map(
    (character, i): [number, number, number, number] => [character, i, 25, 5]
  )
  const items = [glyphs(1, [0x78, 9, 20, 5], ...over, [0x79, 9, 30, 5])]
  expect(wordsOf(items)).toEqual([[`x${letter}y`]])
})

describe("combining marks as TeX and its fonts place them", () => {
  /** Character, place, width and, unless it is that of the line, baseline. */
  type Placed = readonly [string, number, number, number?]
  const read = (...stream: Placed[]) => {
    const items = stream.map(([character, x, width, y = 50]): Item => ({
      ...{ type: "glyphs", font: 1, expansion: 0, baseline: points(y) },
      glyphs: Int32Array.of(
        character.codePointAt(0)!,
        7,
        points(x),
        points(width)
      ),
    }))
    return lineRows(page(), line(items, 50), none).map(({ words }) =>
      words.map(({ text }) => text).join(" ")
    )
  }
  const [acute, hat, tilde, vector] = ["\u0301", "\u0302", "\u0303", "\u20d7"]

  // All are from lists that rtex made with LuaLaTeX.
  test.each<[string, string, Placed[]]>([
    [
      "hi \\'\\^a x",
      "hi ấ x",
      [
        ["h", 74, 5.56],
        ["i", 79.56, 2.78],
        [hat, 85.67, 0],
        [acute, 85.67, 0],
        ["a", 85.67, 5],
        ["x", 94, 5.28],
      ],
    ],
    [
      "x\\'qy \\'q",
      "xq́y q́",
      [
        ["x", 99.14, 5.28],
        ["q", 104.42, 5.28],
        [acute, 109.7, 0],
        ["y", 109.7, 5.28],
        ["q", 118.31, 5.28],
        [acute, 123.59, 0],
      ],
    ],
    [
      "\\c{\\'q} q",
      "q̧́ q",
      [
        ["q", 82.61, 5.28],
        ["\u0327", 87.89, 0],
        [acute, 90.69, 0],
        ["q", 94.02, 5.28],
      ],
    ],
    [
      "$a + \\hat{b} + \\tilde{g} + \\vec{v}$",
      "a + b̂ + g̃ + v⃗",
      [
        ["𝑎", 74.14, 5.29],
        ["+", 81.65, 7.78],
        [hat, 95.94, 0, 47.56],
        ["𝑏", 91.65, 4.29],
        ["+", 98.3, 7.78],
        [tilde, 114.1, 0],
        ["𝑔", 108.3, 4.77],
        ["+", 115.55, 7.78],
        [vector, 131.13, 0],
        ["𝑣", 125.55, 4.85],
      ],
    ],
    [
      "$\\hat{\\tilde{x}}\\,\\hat{\\imath}$",
      "x̃̂ î",
      [
        [hat, 79.24, 0, 47.04],
        [tilde, 79.24, 0],
        ["𝑥", 73.31, 5.72],
        [hat, 85.01, 0],
        ["𝚤", 80.69, 3.22],
      ],
    ],
  ])("%s", (_, text, stream) => {
    expect(read(...stream)).toEqual([text])
  })

  test("vowel signs that have a width stay in their word", () => {
    const stream: Placed[] = [
      ["क", 20, 6],
      ["ा", 26, 4],
      ["म", 30, 6],
    ]
    expect(read(...stream)).toEqual(["काम"])
  })

  test("a letter has only a few, and none stands alone", () => {
    const many = Array.from({ length: 1000 }, (_, i): Placed[] => [
      [i % 2 ? "\u0316" : acute, 25, 0],
    ]).flat()
    const [after] = read(["q", 20, 5], ...many)
    expect(Array.from(after!)).toHaveLength(9)
    const [before] = read(["x", 5, 5], ...many, ["q", 25, 5])
    expect(Array.from(before!)).toHaveLength(11)
    expect(read(["x", 5, 5], ...many)).toEqual(["x"])
  })
})

test("text without a size is nowhere", () => {
  for (const size of [0, 1e-300]) {
    const matrix = [size, 0, 0, size] as const
    const items: Item[] = [
      { type: "matrix", x: 0, y: 0, matrix },
      write("gone", 20, 50),
    ]
    expect(textRows(page(), items, none)).toEqual([])
  }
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

import { describe, expect, test, vi } from "vitest"

import {
  fontPreparer,
  type PreparedFont,
} from "../../src/display-list/fonts.ts"
import { fontOf, type Outline } from "../../src/display-list/outlines.ts"
import { latin1, prepareSfnt } from "../../src/display-list/sfnt.ts"
import { prepareType1 } from "../../src/display-list/type1.ts"
import { font } from "./lists.ts"

const bytesOf = (text: string) =>
  Uint8Array.from(text, (character) => character.charCodeAt(0))

function encrypt(plain: Uint8Array, key: number): Uint8Array {
  let state = key
  return plain.map((byte) => {
    const secret = byte ^ (state >> 8)
    state = ((secret + state) * 52845 + 22719) & 0xffff
    return secret
  })
}

/** A number or an operator of a glyph's program. */
const operators: Record<string, number[]> = {
  hsbw: [13],
  rmoveto: [21],
  hmoveto: [22],
  vmoveto: [4],
  rlineto: [5],
  hlineto: [6],
  vlineto: [7],
  rrcurveto: [8],
  closepath: [9],
  callsubr: [10],
  return: [11],
  endchar: [14],
  seac: [12, 6],
  div: [12, 12],
  callothersubr: [12, 16],
  pop: [12, 17],
  setcurrentpoint: [12, 33],
}
const program = (text: string) =>
  text.split(" ").flatMap((word) => {
    if (operators[word]) return operators[word]
    const value = Number(word)
    if (Math.abs(value) <= 107) return value + 139
    return [255, value >> 24, value >> 16, value >> 8, value].map(
      (byte) => byte & 0xff
    )
  })

/** A Type 1 font in the form that TeX has, or with its secret part as digits. */
function type1(
  glyphs: Record<string, string>,
  { subroutines = [] as string[], isText = false, encoding = "" } = {}
): Uint8Array {
  const secret = (text: string) =>
    latin1(encrypt(Uint8Array.from([0, 0, 0, 0, ...program(text)]), 4330))
  const entries = Object.entries(glyphs).map(([name, text]) => {
    const code = secret(text)
    return `/${name} ${code.length} RD ${code} ND\n`
  })
  const parts = subroutines.map((text, i) => {
    const code = secret(text)
    return `dup ${i} ${code.length} RD ${code} NP\n`
  })
  const hidden =
    `0000dup /Private 8 dict dup begin /lenIV 4 def\n` +
    `/Subrs ${parts.length} array\n${parts.join("")}ND\n` +
    `2 index /CharStrings ${entries.length} dict dup begin\n` +
    `${entries.join("")}end mark currentfile closefile\n`
  const clear =
    "%!PS-AdobeFont-1.0: Test\n/FontMatrix [0.001 0 0 0.001 0 0] readonly def\n" +
    `/Encoding ${encoding || "StandardEncoding"} def\ncurrentfile eexec\n`
  const encrypted = encrypt(bytesOf(hidden), 55665)
  if (isText) {
    const digits = Array.from(encrypted, (byte) =>
      byte.toString(16).padStart(2, "0")
    )
    return bytesOf(`${clear}${digits.join("").replace(/.{64}/g, "$&\n")}`)
  }
  const segment = (type: number, data: Uint8Array) => {
    const head = new Uint8Array(6)
    head.set([0x80, type])
    new DataView(head.buffer).setUint32(2, data.length, true)
    return [...head, ...data]
  }
  return Uint8Array.from([
    ...segment(1, bytesOf(clear)),
    ...segment(2, encrypted),
    ...segment(1, bytesOf("0000")),
    0x80,
    3,
  ])
}

const plain = { slant: 0, extend: 1 }
/** The font with these outlines, and nothing else. */
function expected(outlines: Record<string, Outline>, text = {}) {
  const all = Array.from(
    { length: 256 },
    (_, i) => outlines[String.fromCharCode(i)] ?? []
  )
  return fontOf(all, text)
}

describe("Type 1 fonts", () => {
  const box =
    "50 600 hsbw 0 0 rmoveto 100 hlineto 200 vlineto closepath endchar"
  const outline = [
    [50, 0],
    [150, 0, 150, 0],
    [150, 200, 150, 200],
  ]

  test("have the shapes that their programs draw", () => {
    const found = expected({ A: outline }, { 66: "A" })
    expect(prepareType1(type1({ A: box }), undefined, plain)).toEqual(found)
    const asText = type1({ A: box }, { isText: true })
    expect(prepareType1(asText, undefined, plain)).toEqual(found)
  })

  test("use the encoding of TeX's map, and its changes", () => {
    const names = Array.from({ length: 256 }, () => ".notdef")
    names[1] = "A"
    const found = prepareType1(type1({ A: box }), names, {
      slant: 0.5,
      extend: 2,
    })
    const changed = [
      [100, 0],
      [300, 0, 300, 0],
      [400, 200, 400, 200],
    ]
    expect(found).toEqual(expected({ "\x01": changed }, { 2: "A" }))
  })

  test("have an encoding of their own", () => {
    const encoding = "256 array\ndup 3 /A put\nreadonly"
    const found = prepareType1(
      type1({ A: box }, { encoding }),
      undefined,
      plain
    )
    expect(found).toEqual(expected({ "\x03": outline }, { 4: "A" }))
  })

  test("draw with subroutines, accents and flat curves", () => {
    const subroutines = ["100 hlineto return", "0 0 callothersubr return"]
    const file = type1(
      {
        a: "0 500 hsbw 10 0 rmoveto 0 callsubr closepath endchar",
        acute: "20 300 hsbw 5 600 rmoveto 50 vlineto closepath endchar",
        aacute: "0 500 hsbw 20 40 7 97 194 seac",
        B: "0 9 hsbw 100 4 div 0 rmoveto 3 vlineto endchar",
        C:
          "0 9 hsbw 0 0 rmoveto 0 1 callothersubr " +
          "50 0 rmoveto 0 2 callothersubr -40 5 rmoveto 0 2 callothersubr " +
          "10 5 rmoveto 0 2 callothersubr 30 0 rmoveto 0 2 callothersubr " +
          "30 0 rmoveto 0 2 callothersubr 10 -5 rmoveto 0 2 callothersubr " +
          "10 -5 rmoveto 0 2 callothersubr " +
          "50 100 0 3 0 callothersubr pop pop setcurrentpoint 7 vlineto endchar",
      },
      {
        subroutines,
        encoding: "x\ndup 1 /aacute put\ndup 2 /B put dup 3 /C put",
      }
    )
    const found = prepareType1(file, undefined, plain)
    expect(found).toEqual(
      expected(
        {
          "\x01": [
            [10, 0],
            [110, 0, 110, 0],
            [45, 607],
            [45, 657, 45, 657],
          ],
          "\x02": [
            [25, 0],
            [25, 3, 25, 3],
          ],
          "\x03": [
            [0, 0],
            [10, 5, 20, 10, 50, 10],
            [80, 10, 90, 5, 100, 0],
            [100, 7, 100, 7],
          ],
        },
        { 2: "á", 3: "B", 4: "C" }
      )
    )
  })

  test("cannot run forever", () => {
    const subroutines = ["0 callsubr 0 callsubr return"]
    const file = type1({ A: `${box} 0 callsubr` }, { subroutines })
    const endless = type1({ A: "0 callsubr" }, { subroutines })
    expect(prepareType1(file, undefined, plain)).not.toBeNull()
    expect(prepareType1(endless, undefined, plain)).toBeNull()
  })

  describe("with one glyph for every character", () => {
    const every = Array.from({ length: 256 }, (_, i) => `dup ${i} /A put`)
    /** Its glyph does the first thing once, and the second 6,561 times. */
    const fontWith = (once: string, often: string) => {
      const subroutines = [often]
      for (let i = 0; i < 4; i++) {
        subroutines.push(`${`${i} callsubr `.repeat(9)}return`)
      }
      const glyph = `0 9 hsbw ${once} 4 callsubr endchar`
      const encoding = `x\n${every.join("\n")}`
      return prepareType1(
        type1({ A: glyph }, { subroutines, encoding }),
        undefined,
        plain
      )
    }

    test("run it once", () => {
      // For each character again, these would be 2 million steps.
      expect(fontWith("9 hlineto", "closepath")).not.toBeNull()
    })
    test("are refused if they would get too large", () => {
      expect(fontWith("9 hlineto", "9 hlineto")).toBeNull()
    })
  })

  test("that are broken have no glyphs, or fewer", () => {
    const good = type1({ A: box })
    for (let length = 0; length < good.length; length += 7) {
      const found = prepareType1(good.slice(0, length), undefined, plain)
      if (found) expect(found.glyphs).toBe(257)
    }
  })
})

const tablesIn = ({ data }: PreparedFont) => {
  const view = new DataView(data.buffer, data.byteOffset)
  return Array.from({ length: view.getUint16(4) }, (_, i) =>
    latin1(data.subarray(12 + 16 * i, 16 + 16 * i))
  )
}

describe("OpenType fonts", () => {
  const made = fontOf(
    [
      [
        [0, 0],
        [9, 0, 9, 0],
        [9, 9, 9, 9],
      ],
    ],
    {}
  )!

  test("keep their outlines and lose the rest", () => {
    const font = prepareSfnt(made.data, 1)!
    expect(font.glyphs).toBe(2)
    expect(tablesIn(font)).toEqual([
      "CFF ",
      "OS/2",
      "cmap",
      "head",
      "hhea",
      "hmtx",
      "maxp",
      "name",
      "post",
    ])
    // The checksum over everything must be the one that readers expect.
    const view = new DataView(font.data.buffer)
    let sum = 0
    for (let at = 0; at < font.data.length; at += 4) sum += view.getUint32(at)
    expect(sum >>> 0).toBe(0xb1b0afba)
  })

  test("can be one of several in a file", () => {
    const start = 20
    const file = new Uint8Array(start + made.data.length)
    file.set(made.data, start)
    const view = new DataView(file.buffer)
    view.setUint32(0, 0x74746366)
    view.setUint32(8, 2)
    view.setUint32(12, 4)
    view.setUint32(16, start)
    // Offsets count from the start of the whole file.
    for (let i = 0; i < view.getUint16(start + 4); i++) {
      const at = start + 12 + 16 * i + 8
      view.setUint32(at, view.getUint32(at) + start)
    }
    expect(prepareSfnt(file, 2)).toEqual(prepareSfnt(made.data, 0))
    expect(() => prepareSfnt(file, 3)).toThrow(TypeError)
  })

  test("whose tables lie over each other are refused", () => {
    const file = made.data.slice()
    const view = new DataView(file.buffer)
    const [first, second] = [12, 12 + 16]
    for (const at of [first, second]) {
      view.setUint32(at + 8, 0)
      view.setUint32(at + 12, file.length)
    }
    expect(() => prepareSfnt(file, 1)).toThrow("overlapping")
  })

  test("that are cut off or of another kind are refused", () => {
    for (let length = 0; length < made.data.length - 4; length += 5) {
      expect(() => prepareSfnt(made.data.slice(0, length), 1)).toThrow(
        TypeError
      )
    }
    expect(prepareSfnt(bytesOf("wOFF".padEnd(100, "\0")), 1)).toBeNull()
  })
})

describe("the font preparer", () => {
  const files: Record<string, Uint8Array> = {
    "cmr10.pfb": type1({ A: "0 9 hsbw 5 hlineto 5 vlineto endchar" }),
    "own.enc": bytesOf("% /no\n/Own [ /.notdef /A ] def"),
    "a.otf": fontOf(
      [
        [
          [0, 0],
          [9, 0, 9, 0],
        ],
      ],
      {}
    )!.data,
    "bad.otf": bytesOf("OTTO"),
  }
  const map = [
    "% a comment",
    "cmr10 CMR10 <cmr10.pfb",
    'own CMR10 " .1 SlantFont OwnEncoding ReEncodeFont " <[own.enc <cmr10.pfb',
    "gone CMR10 <gone.pfb",
    "bitmap",
  ].join("\n")
  const source = () => ({
    map: vi.fn(async () => map),
    read: vi.fn(async (name: string) => files[name] ?? null),
  })
  const tfm = (name: string) => font({ filename: "", name })

  test("finds the files that a font needs, and each once", async () => {
    const { map, read } = source()
    const prepare = fontPreparer({ map, read })
    expect((await prepare(font()))!.glyphs).toBe(2)
    expect(map).not.toHaveBeenCalled()
    const [a, b, c] = await Promise.all([
      prepare(tfm("cmr10")),
      prepare({ ...tfm("cmr10"), size: 5 }),
      prepare(tfm("own")),
    ])
    expect(a!.text).toEqual({ 66: "A" })
    expect(b).toBe(a)
    expect(c!.text).toEqual({ 2: "A" })
    expect(map).toHaveBeenCalledTimes(1)
  })

  test("gives null for a font that cannot be drawn", async () => {
    const prepare = fontPreparer(source())
    for (const name of ["gone", "bitmap", "unknown", "constructor"]) {
      expect(await prepare(tfm(name)), name).toBeNull()
    }
    for (const filename of ["bad.otf", "gone.otf"]) {
      expect(await prepare(font({ filename })), filename).toBeNull()
    }
  })

  test("tries again after a file could not be loaded", async () => {
    const { map, read } = source()
    const prepare = fontPreparer({ map, read })
    read.mockRejectedValueOnce(new Error("no network"))
    await expect(prepare(font())).rejects.toThrow("no network")
    expect(await prepare(font())).not.toBeNull()
  })
})

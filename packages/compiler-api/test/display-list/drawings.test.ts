import { describe, expect, test } from "vitest"

import {
  apply,
  type DisplayList,
  identity,
  isDrawable,
  type Item,
  type Matrix,
  readDisplayList,
  spPerPoint,
  tags,
  transformed,
} from "../../src/display-list/index.ts"
import { points } from "./lists.ts"
import {
  drawing,
  form,
  group,
  pageOf,
  picture,
  record,
  resource,
} from "./records.ts"

const read = (...records: Uint8Array[]) => readDisplayList(pageOf(...records))
const typesOf = ({ other }: DisplayList) => other.map(({ type }) => type)
const unknowns = ({ other }: DisplayList) =>
  other.flatMap((item) => (item.type === "unknown" ? item.what : []))
const styleOf = (list: DisplayList) =>
  Object.assign(
    {},
    ...list.other.map((item) => (item.type === "style" ? item.style : {}))
  )

/** TeX's own `\pdfsave`, which is 0, or `\pdfrestore`, which is 2. */
const saveAt = (operation: number, x: number, y: number) =>
  record(
    tags.matrix,
    Uint8Array.of(operation),
    ...[x, y].map(points),
    Uint8Array.of(0, 0)
  )

/** Where each outline is on the page, in points from its top left corner. */
function places({ other }: DisplayList): number[][] {
  const saved: Matrix[] = []
  let matrix = identity
  const steps = [2, 2, 6, 0]
  return other.flatMap((item: Item) => {
    if (item.type === "save") saved.push(matrix)
    else if (item.type === "restore") matrix = saved.pop() ?? identity
    else if (item.type === "transform" || item.type === "matrix")
      matrix = transformed(matrix, item)
    if (item.type !== "path" || (!item.fill && !item.stroke)) return []
    const found: number[] = []
    for (let i = 0; i < item.path.length;) {
      const end = i + 1 + steps[item.path[i]!]!
      for (i++; i < end; i += 2)
        found.push(...apply(matrix, item.path[i]!, item.path[i + 1]!))
    }
    return [found.map((value) => Math.round((100 * value) / spPerPoint) / 100)]
  })
}

describe("operators", () => {
  test("count from the corner of the page, or from TeX's place", () => {
    const line = "10 20 m 30 50 l S"
    expect(places(read(drawing(line)))).toEqual([[10, 380, 30, 350]])
    const at = { x: 100, y: 200 }
    expect(places(read(drawing(line, at)))).toEqual([[110, 180, 130, 150]])
    // Those on the page move back to nowhere.
    expect(places(read(drawing(line, at), drawing(line)))[1]).toEqual([
      110, 180, 130, 150,
    ])
  })

  test("transform what follows, until they put it back", () => {
    const list = read(
      drawing("q 1 0 0 1 5 7 cm 2 0 0 2 0 0 cm 1 1 m 2 1 l S Q 1 1 m 2 1 l S")
    )
    expect(places(list)).toEqual([
      [7, 391, 9, 391],
      [1, 399, 2, 399],
    ])
    const turned = read(
      drawing("0 1 -1 0 0 0 cm 1 0 m 3 0 l S", { x: 9, y: 9 })
    )
    expect(places(turned)).toEqual([[9, 8, 9, 6]])
    expect(isDrawable(list)).toBe(true)
  })

  test("that move after a q leave LuaTeX with the wrong place", () => {
    const list = read(
      drawing("q", { x: 10, y: 10 }),
      drawing("0 0 m 1 0 l S", { x: 50, y: 50 }),
      drawing("Q 0 0 m 1 0 l S")
    )
    // After the Q a viewer of PDFs is where the q was.
    expect(places(list)).toEqual([
      [50, 50, 51, 50],
      [10, 10, 11, 10],
    ])
  })

  test("that go back with TeX's own restore leave it too", () => {
    const list = read(
      saveAt(0, 10, 10),
      drawing("0 0 m 1 0 l S", { x: 50, y: 50 }),
      saveAt(2, 10, 10),
      drawing("0 0 m 1 0 l S", { x: 10, y: 10 })
    )
    expect(places(list)).toEqual([
      [50, 50, 51, 50],
      [10, 10, 11, 10],
    ])
    // LuaTeX goes on from where the restore is, and a viewer from the save.
    const elsewhere = read(
      saveAt(0, 10, 10),
      saveAt(2, 60, 10),
      drawing("0 0 m 1 0 l S", { x: 60, y: 10 })
    )
    expect(places(elsewhere)).toEqual([[10, 10, 11, 10]])
    expect(isDrawable(elsewhere)).toBe(true)
  })

  test("of every kind for outlines", () => {
    const list = read(
      drawing("1 1 m 2 2 3 3 4 4 c 5 5 6 6 v 7 7 8 8 y h f*"),
      drawing("0 0 10 10 re W n 0 0 5 5 re B 0 0 m 1 1 l s")
    )
    expect(unknowns(list)).toEqual([])
    const paths = list.other.flatMap((item) =>
      item.type === "path" ? { ...item, path: item.path.length } : []
    )
    expect(paths).toMatchObject([
      { fill: "evenodd", stroke: false, clip: null, path: 3 + 3 * 7 + 1 },
      { fill: null, stroke: false, clip: "nonzero" },
      { fill: "nonzero", stroke: true, clip: null },
      { fill: null, stroke: true, clip: null, path: 7 },
    ])
  })

  test("for lines and colours", () => {
    const list = read(
      drawing("2 w 1 J 2 j 4 M [3 1.5] 1 d 1 0 0 rg 0 0 1 RG"),
      drawing("0 0 m 1 1 l S")
    )
    expect(styleOf(list)).toEqual({
      lineWidth: 2 * spPerPoint,
      lineCap: "round",
      lineJoin: "bevel",
      miterLimit: 4,
      dash: [3 * spPerPoint, 1.5 * spPerPoint],
      dashStart: spPerPoint,
      fill: [255, 0, 0],
      stroke: [0, 0, 255],
    })
    expect(isDrawable(list)).toBe(true)
  })

  test.each([
    "BT /F1 9 Tf (a) Tj ET",
    "/Im1 Do",
    "/Pattern cs /P1 scn",
    "/a gs",
    "/a sh",
    "/OC /MC0 BDC",
    "Q",
    "1 2 m 3 4 l q",
    "1 2 l S",
    "1 2 3 m",
    "1 2",
    "1 (a) m",
    "[1 2 d",
    "[-1] 0 d",
    "[0 0] 0 d",
    "-1 w",
    "3 J",
    "0.5 M",
    "1e3 w",
    "99999999 w",
    "1 0 0 1 99999999999 0 cm",
    "W n",
    "<< /a 1",
    ")",
    "what",
    "\u0000\u0001\u0002",
    `${"[".repeat(5000)}`,
  ])("that nobody knows need the PDF: %s", (data) => {
    expect(isDrawable(read(drawing(data)))).toBe(false)
  })

  test("for dashes on a line without a width, if it is not stretched", () => {
    const line = (width: number, matrix: string) =>
      read(drawing(`${width} w [2 1] 0 d ${matrix} cm 0 0 m 9 9 l S`))
    expect(isDrawable(line(0, "0 3 -3 0 0 0"))).toBe(true)
    expect(isDrawable(line(0, "9 0 0 1 0 0"))).toBe(false)
    expect(isDrawable(line(1, "9 0 0 1 0 0"))).toBe(true)
  })

  test("may say what they are for", () => {
    const list = read(
      drawing("/Span << /ActualText (a\\)b) >> BDC 0 0 m 1 1 l S EMC % no")
    )
    expect(unknowns(list)).toEqual([])
  })

  test("that begin an outline have to draw it", () => {
    expect(unknowns(read(drawing("0 0 m 1 1 l")))).toEqual(["path"])
    // Whatever comes between them, also if it draws nothing.
    const color = record(tags.color, Uint8Array.of(1, 0, 0, 0, 3, 0), "1 g")
    const colored = read(drawing("0 0 m 1 1 l"), color, drawing("S"))
    expect(isDrawable(colored)).toBe(false)
    const interrupted = read(drawing("0 0 m 1 1 l"), picture("a.png"))
    expect(isDrawable(interrupted)).toBe(false)
  })
})

describe("names", () => {
  test("that every object has mean nothing", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const text = `<< /ShadingType 2 /ColorSpace /${name} /Coords [0 0 0 5]
        /Function << /FunctionType 2 /Domain [0 1] /C0 [] /C1 [] /N 1 >> >>`
      const list = read(resource("Shading", "s", text), drawing("/s sh"))
      expect(isDrawable(list), name).toBe(false)
    }
  })

  test("for transparency", () => {
    const list = read(
      resource("ExtGState", "a", "<< /ca .5 /CA 0.25 /BM /Multiply >>"),
      drawing("/a gs")
    )
    expect(styleOf(list)).toEqual({
      fillAlpha: 0.5,
      strokeAlpha: 0.25,
      blend: "multiply",
    })
    for (const other of [
      "/BM /What",
      "/Font [1 0 R 9]",
      "/ca 2",
      "/AIS true",
    ]) {
      const text = `<< ${other} >>`
      const list = read(resource("ExtGState", "a", text), drawing("/a gs"))
      expect(isDrawable(list), other).toBe(false)
    }
  })

  const color = (c0: string, c1: string, n = 1) =>
    `<< /FunctionType 2 /Domain [0 1] /C0 [${c0}] /C1 [${c1}] /N ${n} >>`
  const shading = (what: string) =>
    read(
      resource("Shading", "s", `<< /ColorSpace /DeviceRGB ${what} >>`),
      drawing("/s sh", { x: 10, y: 10 })
    )

  test("for a change of colour along a line", () => {
    const parts = `[${color("1 0 0", "0 1 0")} ${color("0 1 0", "0 0 1")}]`
    const list = shading(
      `/ShadingType 2 /Domain [0 100] /Coords [0 0 0 50] /Extend [true false]
       /Function << /FunctionType 3 /Domain [0 100] /Functions ${parts}
       /Bounds [25] /Encode [0 1 0 1] >>`
    )
    expect(unknowns(list)).toEqual([])
    expect(list.other).toMatchObject([
      {
        type: "shading",
        shading: {
          from: [10, 10].map((value) => expect.closeTo(value * spPerPoint, -1)),
          to: [10, -40].map((value) => expect.closeTo(value * spPerPoint, -1)),
          extend: [true, false],
          stops: [
            { at: 0, color: [255, 0, 0] },
            { at: 0.25, color: [0, 255, 0] },
            { at: 0.25, color: [0, 255, 0] },
            { at: 1, color: [0, 0, 255] },
          ],
        },
      },
    ])
  })

  test("for others of these that a canvas does not draw", () => {
    const line = "/ShadingType 2 /Coords [0 0 0 50]"
    const change = `/Function ${color("1 0 0", "0 1 0")}`
    expect(isDrawable(shading(`${line} ${change}`))).toBe(true)
    for (const other of [
      `/ShadingType 1 ${change}`,
      line,
      `${line} /Function 5 0 R`,
      `${line} ${change} /BBox [0 0 1 1]`,
      `${line} /Function ${color("1", "0")}`,
      `${line} /Function ${color("1 0 0", "0 1 0", -1)}`,
      `/ShadingType 3 /Coords [0 0 5 50 0 5] ${change}`,
    ]) {
      expect(isDrawable(shading(other)), other).toBe(false)
    }
  })
})

describe("a saved box", () => {
  test("is drawn at its place and in its size", () => {
    const box = form([drawing("0 0 m 20 10 l S")], {
      x: 100,
      y: 50,
      width: 40,
      height: 10,
    })
    const list = read(box, drawing("0 0 m 1 0 l S"))
    expect(places(list)).toEqual([
      [100, 60, 140, 50],
      [0, 400, 1, 400],
    ])
    expect(typesOf(list)).toEqual([
      "save",
      "transform",
      "path",
      "path",
      "restore",
      "path",
    ])
    expect(isDrawable(list)).toBe(true)
  })

  test("can be a group, and says whether that mixes colours", () => {
    const mix = resource("ExtGState", "m", "<< /BM /Screen >>")
    const inner = [mix, drawing("/m gs 0 0 9 9 re f")]
    const list = read(form(inner, { attributes: group }))
    const found = list.other.find(({ type }) => type === "group")
    expect(found).toMatchObject({ blends: true, x: points(-1) })
    expect(typesOf(list).slice(-2)).toEqual(["groupEnd", "restore"])
    // Outside of one it mixes with what is around it.
    const plain = form([form(inner)], { attributes: group })
    expect(read(plain).other).toContainEqual(
      expect.objectContaining({ type: "group", blends: true })
    )
    // Without /I it would mix with what is under the group, too.
    const open = "/Group << /S /Transparency >>"
    expect(isDrawable(read(form(inner, { attributes: open })))).toBe(false)
    expect(isDrawable(read(form([form(inner)], { attributes: open })))).toBe(
      false
    )
    for (const content of [[], [drawing("0 0 9 9 re f")]])
      expect(isDrawable(read(form(content, { attributes: open })))).toBe(true)
    const knockout = "/Group << /S /Transparency /K true >>"
    expect(isDrawable(read(form([], { attributes: knockout })))).toBe(false)
    expect(isDrawable(read(form([], { attributes: "/OC 5 0 R" })))).toBe(false)
  })

  const mask = (content: Uint8Array[], attributes = group) => [
    resource("ExtGState", "k", "<< /SMask << /S /Luminosity /G 7 0 R >> >>"),
    form(content, { use: 1, attributes }),
    drawing("/k gs", { x: 30, y: 60 }),
  ]

  test("can be a mask", () => {
    const list = read(...mask([drawing("1 g 0 0 9 9 re f")]))
    expect(list.other).toMatchObject([
      { type: "mask", x: points(30), y: points(50) },
    ])
    const [item] = list.other
    const inner = item?.type === "mask" && item.form?.items
    expect(inner).toMatchObject([{ type: "style" }, { type: "path" }])
    expect(isDrawable(list)).toBe(true)
    expect(isDrawable(read(...mask([], "")))).toBe(false)
  })

  test("does not have many masks in each other", () => {
    const draw = (data: string) => read(...mask([]).slice(0, 2), drawing(data))
    const nest = (count: number) =>
      "q /k gs ".repeat(count) + "Q ".repeat(count)
    expect(isDrawable(draw(nest(3)))).toBe(true)
    expect(isDrawable(draw(nest(4)))).toBe(false)
    expect(isDrawable(draw("/k gs ".repeat(9)))).toBe(true)
    expect(isDrawable(draw("q /k gs Q ".repeat(9)))).toBe(true)
    // They go on in a box inside.
    const inside = [...mask([]).slice(0, 2), drawing(nest(3))]
    const around = [...mask([]).slice(0, 2), drawing("q /k gs"), form(inside)]
    expect(isDrawable(read(...around, drawing("Q")))).toBe(false)
  })

  test("that is a mask needs the PDF if something in it does", () => {
    expect(isDrawable(read(...mask([drawing("/x gs")])))).toBe(false)
    expect(isDrawable(read(...mask([picture("a.png")])))).toBe(false)
    const [names, , use] = mask([])
    expect(isDrawable(read(names!, use!))).toBe(false)
  })

  test("has to put back what it saves, and does not reach outside", () => {
    expect(isDrawable(read(form([drawing("q")]), drawing("Q")))).toBe(false)
    expect(isDrawable(read(drawing("q"), form([drawing("Q")])))).toBe(false)
  })
})

test("images are the same if their file and page are", () => {
  const list = read(
    picture("a.png"),
    picture("b.pdf", 2),
    picture("a.png"),
    picture("b.pdf", 3)
  )
  const indexes = list.other.map((item) => item.type === "image" && item.index)
  expect(indexes).toEqual([1, 2, 1, 3])
  expect([...list.images]).toEqual([
    [1, { file: "a.png", page: 1 }],
    [2, { file: "b.pdf", page: 2 }],
    [3, { file: "b.pdf", page: 3 }],
  ])
})

describe("a page that would take long comes from the PDF", () => {
  // Each takes well below half a second here. Some took over ten without limits.
  const enough = 3000
  const refused = (list: Uint8Array, why: string) => {
    const start = Date.now()
    expect(() => readDisplayList(list)).toThrow(why)
    expect(Date.now() - start).toBeLessThan(enough)
  }

  test("with too many outlines or places", () => {
    refused(pageOf(drawing("0 0 1 1 re f ".repeat(90_000))), "size")
    refused(pageOf(drawing("0 0 m 1 1 l S ".repeat(70_000))), "too much")
    refused(pageOf(drawing(`0 0 m ${"1 1 l ".repeat(150_000)} S`)), "too much")
    refused(pageOf(drawing("q ".repeat(150_000))), "too much")
  })

  test("with long outlines and large areas", () => {
    const zigzag = (height: number) => {
      const steps = "0 0 l 1 HEIGHT l ".replace("HEIGHT", String(height))
      return pageOf(drawing(`0 0 m ${steps.repeat(20_000)} S`))
    }
    expect(isDrawable(readDisplayList(zigzag(10)))).toBe(true)
    refused(zigzag(100), "too much")
    // Each dot takes longer than the line under it.
    const dots = `0 0 m ${"0 0 l 100 100 l ".repeat(1000)} S`
    expect(isDrawable(read(drawing(dots)))).toBe(true)
    refused(pageOf(drawing(`[0.5] 0 d ${dots}`)), "too much")
    const fill = "0 0 300 400 re f "
    expect(isDrawable(read(drawing(fill.repeat(400))))).toBe(true)
    refused(pageOf(drawing(fill.repeat(600))), "too much")
    // Only what the clip leaves counts.
    const clipped = `0 0 30 40 re W n ${fill.repeat(600)}`
    expect(isDrawable(read(drawing(clipped)))).toBe(true)
    refused(pageOf(drawing(`q ${clipped} Q ${fill.repeat(600)}`)), "too much")
  })

  test("with many things in clips in clips", () => {
    const clips = (count: number) =>
      drawing("0 0 m 300 0 l 290 400 l h W n ".repeat(count))
    const marks = drawing("0 0 9 9 re f ".repeat(20_000))
    expect(isDrawable(read(clips(6), marks))).toBe(true)
    refused(pageOf(clips(200), marks), "too much")
    refused(pageOf(clips(200), form([marks])), "too much")
  })

  test("with many names that say nothing", () => {
    const long = `<< /X [${"1 ".repeat(30_000)}] >>`
    const uses = Array.from({ length: 20_000 }, () => drawing("/a gs"))
    const start = Date.now()
    const list = read(resource("ExtGState", "a", long), ...uses)
    expect(isDrawable(list)).toBe(false)
    expect(Date.now() - start).toBeLessThan(enough)
  })

  test("with too many things through a mask, and boxes in boxes", () => {
    const mask = [
      resource("ExtGState", "k", "<< /SMask << /S /Luminosity /G 7 0 R >> >>"),
      form([], { use: 1, attributes: group }),
    ]
    const many = "0 0 20 10 re f ".repeat(200)
    const small = pageOf(...mask, drawing(`/k gs ${many}`))
    expect(isDrawable(readDisplayList(small))).toBe(true)
    // The mask and the areas are as large as the page.
    const large = `15 0 0 40 0 0 cm ${many}`
    const withMask = (data: string) => pageOf(...mask, drawing(data))
    refused(withMask(large.replace("cm", "cm /k gs")), "too much")
    const without = readDisplayList(
      withMask(large.replace("cm", "cm q /k gs Q"))
    )
    expect(isDrawable(without)).toBe(true)

    const nest = (depth: number, attributes: string): Uint8Array =>
      form(depth > 1 ? [nest(depth - 1, attributes)] : [], { attributes })
    expect(isDrawable(read(nest(12, "")))).toBe(true)
    refused(pageOf(nest(13, "")), "forms")
    refused(pageOf(nest(5, group)), "groups")
  })
})

test("any broken byte gives another page or a TypeError", () => {
  const good = pageOf(
    resource("ExtGState", "k", "<< /SMask << /S /Luminosity /G 7 0 R >> >>"),
    form([drawing("1 g 0 0 9 9 re f")], { use: 1, attributes: group }),
    drawing("q /k gs 1 0 0 1 5 5 cm 0 0 m 1 1 2 2 3 3 c S Q", { x: 1, y: 2 }),
    form([picture("a.png")]),
    record(0x7e, "newer than this")
  )
  expect(isDrawable(readDisplayList(good))).toBe(true)
  const check = (bytes: Uint8Array) => {
    let list: DisplayList
    try {
      list = readDisplayList(bytes)
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError)
      return
    }
    expect(places(list).flat().every(Number.isFinite)).toBe(true)
  }
  for (let at = 0; at < good.length; at++) {
    for (const value of [0, 0x20, 0x39, 0x7f, 0xff]) {
      const bytes = good.slice()
      bytes[at] = value
      check(bytes)
    }
    const short = good.slice(0, at)
    if (at >= 16) new DataView(short.buffer).setUint32(8, at, true)
    check(short)
  }
})

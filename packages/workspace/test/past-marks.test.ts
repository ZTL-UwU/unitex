import type {
  PageBox,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import type { Change, Comparison, DiffRow } from "@unitex/history"
import type { PageText } from "@unitex/preview"
import type { FileId, ProjectPath } from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import { findLines, joined, type SourceFile } from "../src/past/lines.ts"
import { makeMarks, makeScrollMap, otherLine } from "../src/past/marks.ts"
import { matchWords, tokensOf, visible, wordsOf } from "../src/past/words.ts"

const id = "main" as FileId
const path = (name: string) => name as ProjectPath

/** Text on a page, 10 points high, 5 for each letter. */
const run = (text: string, y: number, x = 70, page = 0): PageText => ({
  page,
  x,
  y,
  width: 5 * text.length,
  height: 10,
  text,
})
const file = (text: string, name = "main.typ"): SourceFile => ({
  id,
  path: path(name),
  text,
})
const typst = async (text: string, texts: PageText[]) =>
  (await findLines({
    language: "typst",
    main: path("main.typ"),
    files: [file(text)],
    texts,
    jumps: null,
    isCurrent: () => true,
  }))!

describe("words", () => {
  const match = (source: string, pages: string) => {
    const words = pages.split(" ")
    return Array.from(matchWords(source.split(" "), words), (at) =>
      at < 0 ? null : words[at]
    )
  }

  test("text that is there twice is only found with what is around it", () => {
    // A heading is in the table of contents too.
    const pages = "contents old mixing 1 old mixing we measured it twice"
    expect(match("old mixing we measured it", pages)).not.toContain(null)
    expect(matchWords(["old", "mixing"], pages.split(" "))).toEqual(
      new Int32Array([-1, -1])
    )
  })

  test("a single word counts only between others", () => {
    expect(
      match("the tide was six times a day", "the tide was two times a day")
    ).toEqual(["the", "tide", "was", null, "times", "a", "day"])
    expect(match("align figure", "the figure shows")).toEqual([null, null])
  })

  test("a word that is divided at the end of a line is one", () => {
    const words = wordsOf([run("a demon-", 10), run("stration of", 22)])
    expect(words.map(({ text }) => text)).toEqual(["a", "demonstration", "of"])
    expect(words[1]!.boxes.map(({ y }) => y)).toEqual([10, 22])
  })

  test("what is only for the compiler is left out", () => {
    const words = (text: string, language: "latex" | "typst") =>
      tokensOf(text, language).map(({ text, line }) => `${line} ${text}`)
    expect(
      words(
        "\\section{Old one}\\label{sec:a}\nsee~\\ref{sec:a}, 5\\% more % why\n\\begin{comment}\nno\n\\end{comment}\nend",
        "latex"
      )
    ).toEqual(["1 old", "1 one", "2 see", "2 5", "2 more", "6 end"])
    expect(
      words(
        "#set text(size: 10pt)\n= Old one <a>\nsee @fig:b /* no\nno */ https://a.org // no",
        "typst"
      )
    ).toEqual(["2 old", "2 one", "3 see", "4 https", "4 a", "4 org"])
  })
})

/** Rows of text that TeX made of whole lines, `perRow` lines on each. */
const latexJumps = (rows: { box: PageBox; lines: [number, number][] }[]) => ({
  async sourceToPage({ line }: SourceLocation) {
    const own = rows.filter(({ lines }) => lines.some(([n]) => n === line))
    // As SyncTeX does, something near if it does not know.
    return (own.length > 0 ? own : rows.slice(0, 1)).map(({ box }) => box)
  },
  async pageToSource({ x, y }: PageLocation) {
    const row = rows.find(({ box }) => y >= box.y && y <= box.y + box.height)
    const line = row?.lines.findLast(([, from]) => x >= from)?.[0]
    return line ? { path: path("main.tex"), line } : null
  },
})

test("LaTeX's answers count only if they lead back to the line", async () => {
  const box = (y: number) => ({ page: 0, x: 70, y, width: 240, height: 10 })
  const source = [
    "\\documentclass{article}",
    "\\begin{document}",
    "Old words here",
    "and some more",
    "\\hline",
    "% nothing",
    "$x$",
    "\\end{document}",
  ].join("\n")
  const lines = await findLines({
    language: "latex",
    main: path("main.tex"),
    files: [file(source, "main.tex")],
    texts: [run("Old words here and some more", 100)],
    jumps: latexJumps([
      {
        box: box(100),
        lines: [
          [3, 0],
          [4, 70 + 120],
        ],
      },
    ]),
    isCurrent: () => true,
  })
  const own = lines!.get(id)!
  expect([...own.keys()]).toEqual([3, 4])
  expect(own.get(3)!.boxes).toEqual([{ ...box(100), width: 120 }])
  expect(own.get(4)!.boxes).toEqual([{ ...box(100), x: 190, width: 120 }])
  expect(own.get(3)!.words.map(({ at }) => at)).toEqual([0, 1, 2])
})

test("stops when nobody waits any more", async () => {
  const lines = await findLines({
    language: "latex",
    main: path("a.tex"),
    files: [file("a\nb", "main.tex")],
    texts: [],
    jumps: latexJumps([]),
    isCurrent: () => false,
  })
  expect(lines).toBeNull()
})

const row = (
  line: number | null,
  lineBefore: number | null,
  pieces: DiffRow["pieces"],
  kind: DiffRow["kind"],
  change: string | null = null
): DiffRow => ({ line, lineBefore, pieces, kind, change })
const change = (id: string, kind: Change["kind"]): Change =>
  ({ id, kind, authors: ["tom"], file: "main" }) as unknown as Change

const comparison = (rows: DiffRow[], changes: Change[]): Comparison => ({
  from: 1,
  to: 2,
  files: [
    {
      id,
      path: path("main.typ"),
      was: null,
      status: "changed",
      rows,
      before: null,
      after: null,
      changes,
    },
  ],
})
const people = () => [{ initials: "TR", color: 2 as const }]

describe("marks", () => {
  const rows = [
    row(1, 1, [{ text: "The tide moves the water", state: "same" }], "same"),
    row(
      2,
      2,
      [
        { text: "We measured it ", state: "same" },
        { text: "twice", state: "removed" },
        { text: "three times", state: "added" },
        { text: " in spring", state: "same" },
      ],
      "mixed",
      "a"
    ),
    row(
      null,
      3,
      [{ text: "All of this went", state: "removed" }],
      "removed",
      "b"
    ),
    row(3, 4, [{ text: "// not printed", state: "added" }], "added", "c"),
  ]
  const compared = comparison(rows, [
    change("a", "reworded"),
    change("b", "removed"),
    change("c", "added"),
  ])

  test("are on the words that changed, on both sides", async () => {
    const after = await typst(
      "The tide moves the water\nWe measured it three times in spring\n// not printed",
      [
        run("The tide moves the water", 100),
        run("We measured it three", 112),
        run("times in spring", 124),
      ]
    )
    const { marks, places } = makeMarks(compared, "after", after, people)
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({
      id: "a",
      kind: "added",
      people: people(),
      bars: [{ page: 0, x: 70, y: 112, height: 22 }],
    })
    const [first, second] = marks[0]!.boxes
    expect(first).toMatchObject({ page: 0, y: 112, height: 10 })
    // How wide letters are is a guess.
    expect(Math.abs(first!.x - 145)).toBeLessThan(2)
    expect(first!.x + first!.width).toBeCloseTo(170)
    expect(second).toMatchObject({ page: 0, x: 70, y: 124, height: 10 })
    expect(Math.abs(second!.width - 25)).toBeLessThan(3)
    // What this side does not have leads to what is before it.
    expect(places.get("b")).toMatchObject({ y: 124 })
    expect(places.get("c")).toMatchObject({ y: 124 })

    const before = await typst(
      "The tide moves the water\nWe measured it twice in spring\nAll of this went\n",
      [
        run("The tide moves the water", 100),
        run("We measured it twice in spring", 112),
        run("All of this went", 140),
      ]
    )
    const old = makeMarks(compared, "before", before, () => [])
    expect(old.marks.map(({ id, kind }) => [id, kind])).toEqual([
      ["a", "removed"],
      ["b", "removed"],
    ])
    const [box, ...others] = old.marks[0]!.boxes
    expect(others).toEqual([])
    expect(Math.abs(box!.x - 145)).toBeLessThan(3)
    expect(Math.abs(box!.width - 25)).toBeLessThan(3)
    expect(old.marks[0]!.people).toEqual([])
  })

  test("text that only has other line breaks has none", async () => {
    const lines = await typst("The tide moves\nthe water", [
      run("The tide moves the water", 100),
    ])
    const same = [{ text: "The tide moves", state: "same" as const }]
    const { marks } = makeMarks(
      comparison([row(1, 1, same, "reflowed", "a")], [change("a", "reflowed")]),
      "after",
      lines,
      people
    )
    expect(marks).toEqual([])
  })

  test("a picture is marked where the document shows it", () => {
    const box = { page: 1, x: 70, y: 50, width: 200, height: 90 }
    const lines = new Map([
      [
        id,
        new Map([
          [4, { boxes: [box], words: [], visible: "", pictures: ["img/map"] }],
        ]),
      ],
    ])
    const picture = {
      ...comparison([], []).files[0]!,
      id: "map" as FileId,
      path: path("img/map.pdf"),
      rows: null,
      after: { hash: "a", size: 1 } as never,
      changes: [change("p", "picture")],
    }
    const files = { from: 1, to: 2, files: [picture] }
    const { marks } = makeMarks(files, "after", lines, people)
    expect(marks[0]!.boxes).toEqual([box])
    expect(makeMarks(files, "before", lines, people).marks).toEqual([])
  })
})

test("rows that touch are one box, and others are not", () => {
  const box = (x: number, y: number) => ({
    page: 0,
    x,
    y,
    width: 20,
    height: 10,
  })
  const words = [
    { at: 0, boxes: [box(70, 10)] },
    { at: 1, boxes: [box(95, 10)] },
    { at: 2, boxes: [box(70, 22)] },
    { at: 30, boxes: [box(120, 22)] },
  ]
  expect(joined(words)).toEqual([
    { ...box(70, 10), width: 45 },
    box(70, 22),
    box(120, 22),
  ])
})

describe("scrolling", () => {
  const other = "other" as FileId
  const at = (page: number, y: number) => ({
    boxes: [{ page, x: 70, y, width: 100, height: 10 }],
    words: [],
    visible: "",
    pictures: [],
  })
  const map = makeScrollMap(
    new Map([
      [
        id,
        new Map([
          [10, at(0, 100)],
          [11, at(0, 112)],
          // A figure that went to the top of the next page.
          [12, at(1, 50)],
          [13, at(0, 124)],
          [30, at(1, 200)],
        ]),
      ],
      [other, new Map([[1, at(0, 300)]])],
    ])
  )

  test("leads from a line to its place, or to the one before it", () => {
    expect(map.placeOf(id, 1)).toEqual({ page: 0, x: 0, y: 0 })
    expect(map.placeOf(id, 11)).toMatchObject({ page: 0, y: 108 })
    expect(map.placeOf(id, 12)).toMatchObject({ page: 0, y: 108 })
    expect(map.placeOf(id, 20)).toMatchObject({ page: 0, y: 120 })
    expect(map.placeOf(other, 9)).toMatchObject({ page: 0, y: 296 })
    expect(map.placeOf("none" as FileId, 1)).toBeNull()
  })

  test("leads back, through all files, and never over a figure", () => {
    const line = (page: number, y: number) => map.lineAt({ page, x: 0, y })
    expect(line(0, 0)).toEqual({ file: id, line: 10 })
    expect(line(0, 115)).toEqual({ file: id, line: 11 })
    expect(line(0, 200)).toEqual({ file: other, line: 1 })
    expect(line(1, 55)).toEqual({ file: id, line: 30 })
    expect(line(5, 0)).toEqual({ file: id, line: 30 })
    expect(makeScrollMap(new Map()).lineAt({ page: 0, x: 0, y: 0 })).toBeNull()
  })
})

test("finds a line in the other state", () => {
  const same = [{ text: "a", state: "same" as const }]
  const compared = comparison(
    [
      row(1, 1, same, "same"),
      row(null, 2, same, "removed", "a"),
      row(2, 3, same, "same"),
      row(3, null, same, "added", "b"),
    ],
    []
  )
  expect(otherLine(compared, id, 2, "after")).toBe(2)
  expect(otherLine(compared, id, 3, "after")).toBe(2)
  expect(otherLine(compared, id, 3, "before")).toBe(3)
  expect(otherLine(compared, "else" as FileId, 7, "after")).toBe(7)
})

describe("what prints nothing", () => {
  /** `text` came to the end of a line that stayed. */
  async function marksOf(language: "latex" | "typst", added: string) {
    const name = path(language === "latex" ? "main.tex" : "main.typ")
    const was = "We measured twelve harbours."
    const now = was + added
    const isLatex = language === "latex"
    const source = isLatex
      ? `\\begin{document}\n${now}\n\\end{document}`
      : `\n${now}`
    const box = { page: 0, x: 70, y: 100, width: 300, height: 10 }
    const lines = (await findLines({
      language,
      main: name,
      files: [{ id, path: name, text: source }],
      texts: [run("We measured twelve harbours.", 100)],
      jumps: isLatex ? latexJumps([{ box, lines: [[2, 0]] }]) : null,
      isCurrent: () => true,
    }))!
    const pieces: DiffRow["pieces"] = [
      { text: was, state: "same" },
      { text: added, state: "added" },
    ]
    const compared = comparison(
      [row(2, 2, pieces, "mixed", "a")],
      [change("a", "reworded")]
    )
    return makeMarks(compared, "after", lines, people).marks.length
  }

  test("has no mark behind text that stayed", async () => {
    for (const added of [
      " % todo",
      "% 50 of them",
      "\\label{sec:a}",
      "\\index{harbour}",
      "  ",
    ])
      expect([added, await marksOf("latex", added)]).toEqual([added, 0])
    for (const added of [" // todo", " /* todo */", " <sec:a>"])
      expect([added, await marksOf("typst", added)]).toEqual([added, 0])
  })

  test("but what can be seen keeps the mark of its line", async () => {
    for (const added of [
      " $x^2$",
      " \\textbf{}",
      " 5\\%",
      " \\ref{a}",
      " \\url{a%20b}",
    ])
      expect([added, await marksOf("latex", added)]).toEqual([added, 1])
    for (const added of [" $x^2$", " https://a.org//b", " `//`", " \\/\\/"])
      expect([added, await marksOf("typst", added)]).toEqual([added, 1])
  })

  test("and the rest of a line with a comment is found", async () => {
    expect(await marksOf("latex", " Ten % todo")).toBe(1)
    const words = (text: string, language: "latex" | "typst") =>
      tokensOf(text, language).map(({ text }) => text)
    expect(words("a \\url{x%20y} b % c", "latex")).toEqual([
      "a",
      "x",
      "20y",
      "b",
    ])
    expect(words("a \\\\% b", "latex")).toEqual(["a"])
    expect(words("a https://x.org//y b // c", "typst")).toContain("y")
  })
  test("raw text has no comments, labels or commands", () => {
    const same = (text: string, language: "latex" | "typst") =>
      expect(visible(text, language)).toBe(text)
    same("```\nsrc/*\n```\nWe measured.", "typst")
    same("```c\nint x = 1; // old\n``` and", "typst")
    same("````\n``` // a\n```` and", "typst")
    same("Use `a <div>\n// b` here.", "typst")
    same("Use \\verb|%d| for \\verb*+\\label{a}+ integers.", "latex")
    same("Use \\lstinline[language=C]!%d! or \\lstinline{%d} here.", "latex")
    same("Use \\mintinline{c}|%d| here.", "latex")
    same('\\begin{verbatim}\n% a\nprintf("%d", x);\n\\end{verbatim}', "latex")

    const words = (text: string, language: "latex" | "typst") =>
      tokensOf(text, language).map(({ text }) => text)
    expect(words("Use \\verb|%d \\emph| now % no", "latex")).toEqual([
      "use",
      "d",
      "emph",
      "now",
    ])
    expect(words("`@a <b>` @c // no", "typst")).toEqual(["a", "b"])
  })

  test("and what only looks like raw text hides nothing", () => {
    const hidden = (text: string, language: "latex" | "typst") =>
      visible(text, language).trimEnd()
    // Two backticks are empty raw text.
    expect(hidden("a ``b // c", "typst")).toBe("a ``b")
    expect(hidden("a \\` b // `c`", "typst")).toBe("a \\` b")
    expect(hidden("// `\na // `b", "typst").trim()).toBe("a")
    expect(hidden("% \\begin{verbatim}\na % b", "latex").trim()).toBe("a")
    expect(hidden("a \\\\verb|% b|", "latex")).toBe("a \\\\verb|")
    expect(
      hidden("\\begin{comment}\n\\verb|a|\n\\end{comment}\nb", "latex").trim()
    ).toBe("b")
  })
  test.each([
    ["typst", "a".repeat(1_000_000)],
    ["typst", "`".repeat(500) + "hello world ".repeat(80_000)],
    ["typst", "```` ``` /* ".repeat(80_000)],
    ["latex", ("\\begin{verbatim}\n" + "word ".repeat(100)).repeat(2000)],
    ["latex", ("\\begin{comment}\n" + "word ".repeat(100)).repeat(2000)],
    ["latex", "\\verb|a ".repeat(100_000)],
  ] as const)("a broken %s file takes no longer: %#", (language, text) => {
    const start = performance.now()
    expect(visible(text, language)).toHaveLength(text.length)
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

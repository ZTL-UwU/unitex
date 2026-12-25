import { readdirSync, readFileSync } from "node:fs"
import { gunzipSync, gzipSync } from "node:zlib"
import { describe, expect, test } from "vitest"
import type { PageBox, SourceLocation } from "@unitex/compiler-api"
import {
  readSynctex,
  SynctexError,
  type SynctexContext,
} from "@unitex/compiler-node/synctex"

import type { Answers } from "./generate-synctex.ts"

type Path = SourceLocation["path"]
const context = (root: string, ...files: string[]): SynctexContext => ({
  root,
  files: files as Path[],
})
const at = (path: string, line: number) => ({ path: path as Path, line })

const fixtures = new URL("./synctex-fixtures/", import.meta.url)
const names = readdirSync(fixtures)
  .filter((name) => name.endsWith(".json.gz"))
  .map((name) => name.replace(".json.gz", ""))

async function open(name: string) {
  const read = (extension: string) =>
    readFileSync(new URL(name + extension, fixtures))
  const answers = JSON.parse(gunzipSync(read(".json.gz")).toString()) as Answers
  const synctex = await readSynctex(
    read(".synctex.gz"),
    context("/tmp/unitex-synctex", ...answers.files)
  )
  return { ...answers, synctex }
}

const overlaps = (box: PageBox, [page, , y, , height]: number[]) =>
  box.page === page &&
  box.y < y! + height! + 0.1 &&
  box.y + box.height > y! - 0.1

describe("agrees with the synctex command", () => {
  test("on what is under a word", async () => {
    let same = 0
    let all = 0
    for (const name of names) {
      const { files, words, synctex } = await open(name)
      for (const [page, x, y, , place] of words) {
        // Of files that TeX wrote, we give the place in the project instead.
        if (!place || place[0] < 0) continue
        const ours = synctex.pageToSource({ page, x, y })
        all++
        if (ours?.path === files[place[0]] && ours?.line === place[1]) same++
      }
    }
    expect(all).toBeGreaterThan(5000)
    expect(same / all).toBeGreaterThan(0.9)
  })

  test("on where a line is", async () => {
    let same = 0
    let all = 0
    for (const name of names) {
      const { files, lines, synctex } = await open(name)
      for (const [file, line, box] of lines) {
        if (!box) continue
        const ours = synctex.sourceToPage(at(files[file]!, line))
        all++
        if (ours.some((place) => overlaps(place, box))) same++
      }
    }
    expect(all).toBeGreaterThan(1000)
    expect(same / all).toBeGreaterThan(0.9)
  })
})

// Each word of this document says which line it is from.
describe.each(["words-pdf", "words-pdfxe", "words-pdflua"])("%s", (name) => {
  test("leads from a word to its line", async () => {
    const { words, synctex } = await open(name)
    const off = { ours: 0, command: 0 }
    let all = 0
    for (const [page, x, y, word, place] of words) {
      const line = Number(/^w(\d+)/.exec(word)?.[1])
      if (!line) continue
      all++
      const ours = synctex.pageToSource({ page, x, y })!
      expect(Math.abs(ours.line - line)).toBeLessThanOrEqual(1)
      if (ours.line !== line) off.ours++
      if (place?.[1] !== line) off.command++
    }
    expect(all).toBeGreaterThan(900)
    expect(off.ours / all).toBeLessThan(0.01)
    expect(off.ours).toBeLessThan(off.command)
  })

  test("leads from a line to one of its words", async () => {
    const { words, synctex } = await open(name)
    const missed: string[] = []
    const lines = new Set(words.map(([, , , word]) => /^w\d+/.exec(word)?.[0]))
    for (const id of lines) {
      if (!id) continue
      const [box] = synctex.sourceToPage(at("main.tex", Number(id.slice(1))))
      const found = words.some(
        ([page, x, y, word]) =>
          word.startsWith(id) &&
          /\D/.test(word[id.length]!) &&
          page === box?.page &&
          x >= box.x &&
          x <= box.x + box.width &&
          y >= box.y - 2 &&
          y <= box.y + box.height + 2
      )
      if (!found) missed.push(id)
    }
    expect(missed).toEqual([])
  })
})

/** One page with a line of text for each `text`, 20 points apart. */
function data(inputs: string[], text: [tag: number, line: number][]) {
  const pt = 65536
  return new TextEncoder().encode(
    [
      "SyncTeX Version:1",
      ...inputs.map((name, i) => `Input:${i + 1}:${name}`),
      "Output:pdf",
      "Magnification:1000",
      "Unit:1",
      "X Offset:0",
      "Y Offset:0",
      "Content:",
      "{1",
      `[1,99:0,${700 * pt}:${400 * pt},${700 * pt},0`,
      ...text.flatMap(([tag, line], i) => [
        `(${tag},${line}:${100 * pt},${(100 + i * 20) * pt}:${200 * pt},${10 * pt},0`,
        `g${tag},${line}:${150 * pt},=`,
        `g${tag},${line}:${200 * pt},=`,
        ")",
      ]),
      "]",
      "}1",
      "",
    ].join("\n")
  )
}
/** The middle of line `index` of the text above. */
const middle = (index: number) => ({ page: 0, x: 170, y: 95 + index * 19.9 })

test("converts units and counts pages from 0", async () => {
  const text = new TextDecoder()
    .decode(data(["/p/./main.tex"], [[1, 3]]))
    .replace("Magnification:1000", "Magnification:2000")
    .replace("X Offset:0", "X Offset:4736287") // 1 inch, as XeTeX has it.
  const synctex = await readSynctex(
    new TextEncoder().encode(text),
    context("/p", "main.tex")
  )
  const [box, ...others] = synctex.sourceToPage(at("main.tex", 3))
  expect(others).toEqual([])
  expect(box!.page).toBe(0)
  expect(box!.x).toBeCloseTo((200 / 72.27) * 72 + 72, 3)
  expect(box!.y).toBeCloseTo((180 / 72.27) * 72, 3)
  expect(box!.width).toBeCloseTo((400 / 72.27) * 72, 3)
  expect(box!.height).toBeCloseTo((20 / 72.27) * 72, 3)
  const inside = { page: 0, x: box!.x + 150, y: box!.y + 5 }
  expect(synctex.pageToSource(inside)).toEqual(at("main.tex", 3))
  expect(synctex.pageToSource({ ...inside, page: 1 })).toBeNull()
})

test.each([
  ["the root", "/p", "/p/./a/b.tex"],
  ["an absolute path", "/p/", "/p/a/../a/b.tex"],
  ["a root that is a symbolic link", "/link", "/real/p/./a/b.tex"],
  ["Windows", "C:\\Users\\me\\p", "c:/users/me/p/./a\\b.tex"],
  ["a relative path", "/p", "a/b.tex"],
])("knows a file by %s", async (_, root, name) => {
  const synctex = await readSynctex(
    data([name], [[1, 3]]),
    context(root, "a/b.tex")
  )
  expect(synctex.pageToSource(middle(0))).toEqual(at("a/b.tex", 3))
})

test("knows a decomposed name, as macOS gives it", async () => {
  const synctex = await readSynctex(
    data(["/p/./cafe\u0301.tex"], [[1, 3]]),
    context("/p", "caf\u00e9.tex")
  )
  expect(synctex.sourceToPage(at("caf\u00e9.tex", 3))).toHaveLength(1)
})

test("gives the place before text from outside the project", async () => {
  const files = ["/p/./main.tex", "/p/./main.bbl", "/tex/main.tex"]
  const lines: [number, number][] = [
    [1, 3],
    [2, 8],
    [3, 9],
    [1, 5],
  ]
  const synctex = await readSynctex(
    data(files, lines),
    context("/p", "main.tex")
  )
  expect(lines.map((_, i) => synctex.pageToSource(middle(i))?.line)).toEqual([
    3, 3, 3, 5,
  ])
  const none = await readSynctex(data(files, [[2, 8]]), context("/p", "x.tex"))
  expect(none.pageToSource(middle(0))).toBeNull()
})

test("does not take the page number for text of its line", async () => {
  // Line 99 is where the page was shipped.
  const synctex = await readSynctex(
    data(
      ["/p/./main.tex"],
      [
        [1, 97],
        [1, 99],
      ]
    ),
    context("/p", "main.tex")
  )
  expect(synctex.pageToSource(middle(1))).toEqual(at("main.tex", 97))
  expect(synctex.sourceToPage(at("main.tex", 99))).toEqual(
    synctex.sourceToPage(at("main.tex", 97))
  )
})

describe("data that is damaged or hostile", () => {
  const here = context("/tmp/unitex-synctex", "main.tex")
  const packed = readFileSync(new URL("words-pdf.synctex.gz", fixtures))

  test("reads what there is of data that breaks off", async () => {
    const synctex = await readSynctex(packed.subarray(0, 9000), here)
    expect(synctex.sourceToPage(at("main.tex", 5))).not.toEqual([])
    expect(synctex.pageToSource({ page: 3, x: 200, y: 200 })).toBeNull()
  })

  test.each([
    ["nothing", ""],
    ["another file", "%PDF-1.7\n"],
    ["one endless line", "SyncTeX Version:1\n" + " ".repeat(1e6)],
    ["too many files", "SyncTeX Version:1\n" + "Input:1:a\n".repeat(2e5)],
    ["too many records", "SyncTeX Version:1\n{1\n" + "g1,1:1,=\n".repeat(5e6)],
  ])("refuses %s", async (_, text) => {
    for (const bytes of [new TextEncoder().encode(text), gzipSync(text)])
      await expect(readSynctex(bytes, here)).rejects.toThrow(SynctexError)
  })

  test("answers quickly about boxes in boxes in boxes", async () => {
    const text = "SyncTeX Version:1\n{1\n" + "(1,1:0,0:9,9,9\n".repeat(1e6)
    const synctex = await readSynctex(gzipSync(text), here)
    expect(synctex.sourceToPage(at("main.tex", 1))).toEqual([])
    expect(synctex.pageToSource({ page: 0, x: 0, y: 0 })).toBeNull()
  })

  test("skips records with impossible numbers", async () => {
    const bad = ["(1,1:0", "g1,1:99999999999,0", "g,:,", "h1,0:0,0:1,1,1", ")"]
    const text = new TextDecoder().decode(data(["/p/./main.tex"], [[1, 3]]))
    const synctex = await readSynctex(
      new TextEncoder().encode(
        text.replace("{1\n", "{1\n" + bad.join("\n") + "\n")
      ),
      context("/p", "main.tex")
    )
    expect(synctex.pageToSource(middle(0))).toEqual(at("main.tex", 3))
  })
})

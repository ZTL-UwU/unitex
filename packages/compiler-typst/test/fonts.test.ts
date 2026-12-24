import { readdirSync, readFileSync } from "node:fs"

import type { Diagnostic } from "@unitex/compiler-api"
import { projectPath, type Bytes, type FileChange } from "@unitex/project-model"
import { beforeAll, describe, expect, test, vi } from "vitest"

import { messagesOf } from "../src/diagnostics.ts"
import { Engine } from "../src/engine.ts"
import { isFontFile, isIntact } from "../src/fonts.ts"
import { Coverage, findGaps } from "../src/glyphs.ts"
import * as compiler from "@myriaddreamin/typst-ts-web-compiler"

const root = new URL("..", import.meta.url).pathname
const read = (path: string): Bytes => new Uint8Array(readFileSync(root + path))

const thai = read("test/fonts/thai.ttf")
const main = projectPath("main.typ")
let module: WebAssembly.Module
let shipped: Bytes[]

beforeAll(async () => {
  module = await WebAssembly.compile(
    read(
      "node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm"
    )
  )
  shipped = readdirSync(`${root}fonts`)
    .filter((name) => isFontFile(name))
    .map((name) => read(`fonts/${name}`))
})

const write = (path: string, content: string | Bytes): FileChange => ({
  type: "write",
  path: projectPath(path),
  content:
    typeof content === "string"
      ? { kind: "text", text: content }
      : { kind: "binary", hash: "0".repeat(64) as never, bytes: content },
})
const remove = (path: string): FileChange => ({
  type: "delete",
  path: projectPath(path),
})

/** An engine that shows its files as plain text, one build after another. */
async function project() {
  const engine = await Engine.start(module, shipped)
  return async (...changes: FileChange[]) =>
    engine.build({ changes, main, output: "vector", full: true })
}
const messages = (items: Diagnostic[]) => items.map(({ message }) => message)

const noThai =
  "No font has “ก”, so this text may not show. Add a font file for Thai to the project."

describe("fonts of the project", () => {
  test("are used, wherever they are, until they are removed", async () => {
    const build = await project()
    const text = write("main.typ", '#set text(font: "Test Thai")\nก')
    const without = await build(text)
    expect(messages(without.diagnostics)).toEqual([
      "unknown font family: test thai",
      noThai,
    ])
    const added = await build(write("assets/deep/Thai.TtF", thai))
    expect(added.diagnostics).toEqual([])
    const renamed = await build(
      remove("assets/deep/Thai.TtF"),
      write("b.OTF", thai)
    )
    expect(renamed.diagnostics).toEqual([])
    expect(renamed.data).toEqual(added.data)
    const removed = await build(remove("b.OTF"))
    expect(messages(removed.diagnostics)).toEqual(messages(without.diagnostics))
    expect(removed.data).toEqual(without.data)
  })

  test("a font with the same name and other shapes replaces it", async () => {
    const build = await project()
    const before = await build(write("main.typ", "ก"), write("a.ttf", thai))
    const other = read("test/fonts/thai-changed.ttf")
    const after = await build(write("a.ttf", other))
    expect(after.diagnostics).toEqual([])
    expect(after.data).not.toEqual(before.data)
  })

  test("the shipped font comes first, as on the command line", async () => {
    const build = await project()
    const before = await build(write("main.typ", "A"))
    const serif = write("serif.ttf", read("test/fonts/serif.ttf"))
    expect((await build(serif)).data).toEqual(before.data)
  })

  test("are only set when a font file changes", async () => {
    const add = vi.spyOn(
      compiler.TypstFontResolverBuilder.prototype,
      "add_raw_font"
    )
    const build = await project()
    await build(write("main.typ", "One"), write("a.ttf", thai))
    add.mockClear()
    await build(write("main.typ", "Two"))
    await build(write("image.svg", "<svg/>"))
    expect(add).not.toHaveBeenCalled()
    await build(remove("a.ttf"))
    expect(add).toHaveBeenCalledTimes(17)
    add.mockRestore()
  })

  test.each<[string, string | Bytes]>([
    ["cut off", thai.slice(0, 1000)],
    ["cut off at its start", thai.slice(0, 40)],
    ["empty", new Uint8Array()],
    ["text", "version https://git-lfs.github.com/spec/v1"],
    ["a web page", new TextEncoder().encode("<!doctype html>".repeat(100))],
  ])("one that is %s is left out, with a warning", async (_, content) => {
    const build = await project()
    const { diagnostics, data } = await build(
      write("main.typ", "Text"),
      write("fonts/bad.ttf", content),
      write("good.ttf", thai)
    )
    expect(data).not.toBeNull()
    expect(diagnostics).toEqual([
      {
        severity: "warning",
        message: "cannot use fonts/bad.ttf. It is damaged, or not a font file.",
        file: { in: "project", path: "fonts/bad.ttf" },
        range: null,
        hints: [],
      },
    ])
    const after = await build(write("main.typ", "ก"), remove("fonts/bad.ttf"))
    expect(after.diagnostics).toEqual([])
  })

  test("one that Typst would take without its outlines is left out", async () => {
    const build = await project()
    const font = read("fonts/LibertinusSerif-Italic.otf")
    const { diagnostics } = await build(
      write("main.typ", "Text"),
      write("bad.ttf", font.slice(0, font.length * 0.9))
    )
    expect(messages(diagnostics)).toEqual([
      "cannot use bad.ttf. It is damaged, or not a font file.",
    ])
  })

  test("damaged outlines are found", () => {
    expect(isIntact(thai)).toBe(true)
    for (const font of shipped) expect(isIntact(font)).toBe(true)
    const cff = shipped.find((font) => font[0] === "O".charCodeAt(0))!
    for (const font of [thai, cff]) {
      const damaged = font.slice()
      const view = new DataView(font.buffer)
      for (let entry = 12; ; entry += 16) {
        const tag = new TextDecoder().decode(font.slice(entry, entry + 4))
        if (tag !== "glyf" && tag !== "CFF ") continue
        const last = view.getUint32(entry + 8) + view.getUint32(entry + 12) - 1
        damaged[last]! ^= 1
        break
      }
      expect(isIntact(damaged)).toBe(false)
    }
  })

  test("a collection is checked in every font", () => {
    const collection = read("../../e2e/typst/cjk-subset.ttc")
    expect(isIntact(collection)).toBe(true)
    expect(isIntact(collection.slice(0, -100))).toBe(false)
  })

  test("have 64 MiB together", async () => {
    const build = await project()
    const padded = new Uint8Array(33 * 2 ** 20)
    padded.set(thai)
    const { diagnostics } = await build(
      write("main.typ", "ก"),
      write("a.ttf", padded),
      write("b.ttf", padded),
      write("c.ttf", thai)
    )
    expect(diagnostics).toMatchObject([
      {
        severity: "warning",
        message:
          "cannot use b.ttf. The fonts of a project can have 64 MiB together.",
        file: { path: "b.ttf" },
      },
    ])
  })
})

describe("text that no font has", () => {
  test("is named at its first place, once for each kind", async () => {
    const build = await project()
    const { diagnostics } = await build(
      write("main.typ", 'Text\n😀é #text("กขก") ก\n#include "z.typ"'),
      write("a.typ", "// בדיקה\nதமிழ் ก"),
      write("notes.md", "ಕನ್ನಡ"),
      write("z.typ", "😀")
    )
    expect(diagnostics).toEqual([
      expect.objectContaining({
        severity: "warning",
        message:
          "No font has “😀”, so this text may not show. Add a font file for emoji to the project.",
        file: { in: "project", path: "main.typ" },
        range: { line: 2, column: 1, endLine: 2, endColumn: 3 },
      }),
      expect.objectContaining({
        message: noThai,
        range: { line: 2, column: 12, endLine: 2, endColumn: 13 },
      }),
      expect.objectContaining({
        message: expect.stringContaining("for Tamil"),
        file: { in: "project", path: "a.typ" },
        range: { line: 2, column: 1, endLine: 2, endColumn: 2 },
      }),
    ])
  })

  test("the shipped fonts have more than Latin text", async () => {
    const build = await project()
    const text =
      "Ünïcödé ﬁ “–” € → ☎ ∑ 𝔸 привет αβγ עברית हिन्दी العربية Tiếng Việt e\u0301"
    expect((await build(write("main.typ", text))).diagnostics).toEqual([])
  })

  test("text for the CJK fonts says which font is missing", async () => {
    const build = await project()
    const { diagnostics } = await build(write("main.typ", "中文、カナ 한글"))
    expect(diagnostics).toMatchObject([
      {
        message:
          "No font has “中”, so this text may not show. Add a font file for Chinese, Japanese and Korean to the project.",
        missing: { kind: "font", name: "Noto Sans CJK" },
      },
    ])
    const font = read("../../e2e/typst/cjk-subset.ttc")
    const own = await build(write("main.typ", "中文"), write("cjk.ttc", font))
    expect(own.diagnostics).toEqual([])
  })
})

describe("gaps", () => {
  // "a", "e", the acute accent, and U+1F680.
  const coverage = new Coverage([
    [0x61, 1, 3, 1],
    [0x301, 1, 0x1f680 - 0x302, 1],
  ])
  const gaps = (text: string, isTypst = true) =>
    findGaps(text, coverage, isTypst).map(({ kind, char, line, column }) => [
      kind,
      char,
      line,
      column,
    ])

  test("characters that show nothing need no font", () => {
    expect(gaps("a\u00a0\u200d\ufe0f\u00ad\u2003\ufeff\u2028\u0085")).toEqual(
      []
    )
  })

  test("a letter is there if its parts are", () => {
    expect(gaps("é 🚀")).toEqual([])
    expect(gaps("è")).toEqual([["Latin", "è", 1, 1]])
  })

  test("emoji can be written with ASCII", () => {
    expect(gaps("a\r\n#emoji.rocket 😀")).toEqual([["emoji", "😀", 2, 2]])
    expect(gaps("\\u{1f600} \\u{1F680}")).toEqual([["emoji", "😀", 1, 1]])
    expect(gaps("emoji.rocket", false)).toEqual([])
    expect(gaps("\\u{ffffff}")).toEqual([])
  })

  test("what has no name here is one kind", () => {
    expect(gaps("a\rb 𐤀 \ue000")).toEqual([[null, "𐤀", 2, 3]])
  })

  test("a long text takes no time", () => {
    const text = "Длинный текст с эмодзи 😀 и словами ก.\n".repeat(25_000)
    const start = performance.now()
    findGaps(text, coverage, true)
    expect(performance.now() - start).toBeLessThan(150)
  })
})

test("a font that a PDF cannot have is an error, and not a crash", () => {
  const error = new Error(
    '[SourceDiagnostic { severity: Error, message: "failed to process font `\\"X\\"` (malformed)", trace: [], hints: ["make sure"] }]'
  )
  expect(messagesOf(error)).toEqual([
    'failed to process font `"X"` (malformed)',
  ])
  expect(messagesOf("other")).toEqual(["other"])
})

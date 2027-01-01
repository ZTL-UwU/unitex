import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { Diagnostic } from "@texyon/wasm"
import { describe, expect, test } from "vitest"

import { runBibtex } from "@unitex/bibtex"
import { convertDiagnostics } from "../src/diagnostics.ts"
import { findPositions } from "../src/log-positions.ts"
import { Pages } from "../src/pages.ts"
import { MarkedText } from "../src/marked-text.ts"
import { isIncomplete } from "../src/missing-text.ts"
import { TestBitmap } from "./node-engine.ts"
import { isTexyonWorker, texyonWorkerPolicy } from "../src/policy.ts"

describe("MarkedText", () => {
  test("adds a space at the end of a line, and takes it away again", () => {
    const text = new MarkedText("one\ntwo\r\nthree")
    const [first, second, third] = [1, 2, 3].map((n) => text.endOfLine(n)!)
    text.toggle(second!)
    expect(text.marked).toBe("one\ntwo \r\nthree")
    text.toggle(third!)
    text.toggle(first!)
    expect(text.marked).toBe("one \ntwo \r\nthree ")
    text.toggle(second!)
    expect(text.marked).toBe("one \ntwo\r\nthree ")
    expect(text.text).toBe("one\ntwo\r\nthree")
    expect(text.endOfLine(4)).toBeNull()
  })

  test("says which characters of a line are its own", () => {
    const text = new MarkedText("one\ntwo\nthree")
    text.toggle(5)
    text.toggle(7)
    expect(text.line(2)).toEqual({ text: "t wo ", added: [1, 4] })
    expect(text.line(1)).toEqual({ text: "one", added: [] })
    expect(text.line(4)).toBeNull()
  })

  test("keeps the spaces of other lines when the text changes", () => {
    const text = new MarkedText("one\ntwo\nthree\n")
    for (const line of [1, 2, 3]) text.toggle(text.endOfLine(line)!)
    text.replace("one\ntwo and more\nthree\n")
    expect(text.marked).toBe("one \ntwo and more \nthree \n")
    text.replace("zero\none\ntwo and more\nthree\n")
    expect(text.marked).toBe("zero\none \ntwo and more \nthree \n")
    text.replace("zero\nthree\n")
    expect(text.marked).toBe("zero\nthree \n")
  })
})

describe("missing text", () => {
  const says = (list: string) => [
    "main.tex:3: Underfull \\hbox (badness 10000)",
    `the renderer approximated: ${list}`,
  ]
  test.each([
    "incomplete-classic-font-resources (25)",
    "classic-font-char (1)",
    "undefined-classic-font (1)",
    "missing-tfm (1)",
    "undefined-native-font (1)",
    "missing-native-font (1)",
    "missing-image-resource (1)",
    "pdf-code-text (1)",
    "PSfile (1)",
    "dvipdfmx:catch_phantom (40), pdf:uxobj (7)",
    "something-new (1)",
  ])("%s", (list) => expect(isIncomplete(says(list))).toBe(true))

  test.each([
    "dvipdfmx:catch_phantom (40)",
    "pdf-code-extgstate (2), pdf-code-colorspace (1)",
  ])("not %s", (list) => expect(isIncomplete(says(list))).toBe(false))

  test("not without the message", () =>
    expect(isIncomplete(["Overfull \\hbox (25)"])).toBe(false))
})

describe("positions of errors", () => {
  const error = (line: number): Diagnostic => ({
    severity: "error",
    path: "main.tex",
    line,
    message: "Undefined control sequence",
    help: [],
    source: null,
  })
  const find = (source: string, log: string[]) => {
    const item = error(1)
    return findPositions([item], log, () => source).get(item)
  }

  test("in UTF-16 units", () =>
    expect(
      find("数学 😀 \\nope and more", [
        "! Undefined control sequence.",
        "l.1 数学 😀 \\nope",
        "              and more",
      ])
    ).toEqual({ line: 1, column: 7, endColumn: 12 }))

  test("on a long line, of which TeX shows only a part", () => {
    const words = "word ".repeat(30)
    const source = `${words}\\nope ${words}`
    expect(
      find(source, [
        "! Undefined control sequence.",
        "l.1 ...ord word word word word word word \\nope",
        "                                              word word word word wo...",
      ])
    ).toEqual({ line: 1, column: 151, endColumn: 156 })
  })

  test("not if the part is there more than once", () => {
    const source = "a word \\nope word ".repeat(10)
    expect(
      find(source, [
        "! Undefined control sequence.",
        "l.1 ...word \\nope",
        "                  word a word \\nope...",
      ])
    ).toEqual(undefined)
  })

  test("of a command inside an argument", () =>
    expect(
      find("\\section{A \\nope{} title}", [
        "! Undefined control sequence.",
        "<argument> A \\nope ",
        "                   {} title",
        "l.1 \\section{A \\nope{} title}",
        "                             ",
      ])
    ).toEqual({ line: 1, column: 12, endColumn: 17 }))

  test("of the macro that has the mistake in it", () =>
    expect(
      find("Text \\broken here", [
        "! Undefined control sequence.",
        "\\broken ->\\nope ",
        "                 ",
        "l.1 Text \\broken",
        "                 here",
      ])
    ).toEqual({ line: 1, column: 6, endColumn: 13 }))
})

describe("diagnostics", () => {
  const convert = (
    items: Partial<Diagnostic>[],
    context: Partial<Parameters<typeof convertDiagnostics>[1]> = {}
  ) =>
    convertDiagnostics(
      items.map((item) => ({
        severity: "error",
        path: "main.tex",
        line: 1,
        message: "",
        help: [],
        source: null,
        ...item,
      })),
      {
        log: [],
        isInProject: (path) => path === "main.tex",
        lineOf: () => null,
        columnOf: (_path, _line, column) => column,
        packages: "ready",
        references: "settled",
        ...context,
      }
    )

  test("say which package is missing, and why", () => {
    const items = [{ message: "! LaTeX Error: File `nope.sty' not found" }]
    const missing = { kind: "package", name: "nope.sty" }
    expect(convert(items)).toMatchObject([{ missing, hints: [] }])
    expect(convert(items, { packages: "none" })).toMatchObject([
      { missing, hints: [expect.stringContaining("most common packages")] },
    ])
    expect(convert(items, { packages: "unreachable" })).toMatchObject([
      { missing, hints: [expect.stringContaining("Check your connection")] },
    ])
  })

  test("say which font is missing", () => {
    const [byName, byFile] = convert([
      {
        message:
          'The font "Noto Serif" cannot be found; this may be but usually is not a fontspec bug. Either there is a typo.',
        source: "fontspec",
      },
      {
        message:
          'Font TU/Noto(0)/m/n/10="Noto Sans/OT:script=latn;" at 10.0pt not loadable: Metric (TFM) file or installed font not found',
      },
    ])
    expect(byName).toMatchObject({
      message: 'The font "Noto Serif" cannot be found',
      missing: { kind: "font", name: "Noto Serif" },
    })
    expect(byFile).toMatchObject({ missing: { name: "Noto Sans" } })
  })

  test("name files outside the project without their folder", () =>
    expect(
      convert([{ path: "tex/latex/article.cls", message: "Something" }])
    ).toMatchObject([{ file: { in: "toolchain", name: "article.cls" } }]))

  test("leave out the encoding of databases that hooks.ts reads", () => {
    const message =
      "Invalid UTF-8 byte or sequence at line 4 replaced by U+FFFD"
    const items = [{ message, path: "main.aux" }, { message }]
    expect(convert(items)).toHaveLength(1)
  })
})

test("BibTeX writes a bibliography and a log", async () => {
  const assets = join(import.meta.dirname, "../assets")
  const module = await WebAssembly.compile(
    readFileSync(new URL(import.meta.resolve("@unitex/bibtex/bibtex.wasm")))
  )
  const text = (value: string) => new TextEncoder().encode(value)
  const output = await runBibtex(
    module,
    new Map([
      [
        "bib.aux",
        text("\\citation{é}\n\\bibstyle{plain}\n\\bibdata{a/refs}\n"),
      ],
      ["a/refs.bib", text("@book{é, title={Über 数学}, year=2020}")],
      ["plain.bst", readFileSync(join(assets, "bst/plain.bst"))],
    ])
  )
  const read = (name: string) => new TextDecoder().decode(output.get(name))
  expect(read("bib.bbl")).toContain("\\bibitem{é}")
  expect(read("bib.bbl")).toContain("Über 数学")
  expect(read("bib.blg")).toContain("empty author and editor in é")
})

test("the policy lets the workers read their own files only", () => {
  const policy = texyonWorkerPolicy(["https://unitex.example/assets/"])
  expect(policy).toContain("connect-src https://unitex.example/assets/;")
  expect(policy).not.toMatch(/'unsafe-eval'|'unsafe-inline'|script-src 'self'/)
  expect(texyonWorkerPolicy([])).toContain("connect-src 'none'")
  expect(isTexyonWorker("/assets/texyon-worker-B3xK_9-a.js")).toBe(true)
  expect(isTexyonWorker("/assets/texyon-engine-worker-B3xK_9-a.js")).toBe(true)
  expect(isTexyonWorker("/assets/editor.worker-B3xK.js")).toBe(false)
})

test("Pages closes bitmaps of pages that are gone", () => {
  const pages = new Pages()
  const raster = (index: number) => ({
    index,
    version: 1,
    scale: 1,
    bitmap: new TestBitmap(1, 1, new Uint8Array(4)) as never,
  })
  const page = { version: 1, size: [9, 9], links: [], destinations: [] }
  pages.add([raster(0), raster(1)])
  const [taken] = pages.take([page] as never, false, true)
  expect(TestBitmap.open).toBe(1)
  taken!.image!.bitmap.close()
})

test("the licence notices are those of the files we ship", () => {
  const root = join(import.meta.dirname, "..")
  const read = (path: string) => readFileSync(join(root, path), "utf8")
  const notices = read("THIRD_PARTY_NOTICES.txt")
  const { version } = JSON.parse(
    read("node_modules/@texyon/wasm/package.json")
  ) as { version: string }
  expect(notices).toContain(`Texyon ${version}, the engine`)
  for (const style of readdirSync(join(root, "assets/bst"))) {
    expect(notices).toContain(`  ${style}: Copyright`)
  }
  // The source we link to is the one that BibTeX is built from.
  const [, commit] = /texyon\/tree\/(\w{40})/.exec(notices)!
  expect(
    readFileSync(
      new URL(import.meta.resolve("@unitex/bibtex/build.sh")),
      "utf8"
    )
  ).toContain(commit)
})

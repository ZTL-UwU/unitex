import { readFileSync, readdirSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { expect, test } from "vitest"
import { diagnosticSchema } from "@unitex/compiler-api"
import manifest from "../../../samples/manifest.json" with { type: "json" }
import {
  parseLatexLog,
  parseBibtexLog,
  parseBiberLog,
  parseMakeindexLog,
} from "@unitex/compiler-node/latex-log"

const fixtures = new URL("./fixtures/", import.meta.url)
const read = (name: string) => readFileSync(new URL(name, fixtures))
const context = { files: ["main.tex", "a.tex", "b (2).tex", "café notes.tex"] }
const project = (path: string, line: number) => ({
  file: { in: "project", path },
  range: { line },
})

for (const sample of manifest.samples) {
  if (sample.requirement.language !== "latex" || !sample.diagnostics.length)
    continue
  const files = readdirSync(
    new URL("../../../samples/" + sample.folder, import.meta.url),
    { recursive: true, encoding: "utf8" }
  )
  for (const engine of ["pdf", "pdfxe", "pdflua"]) {
    for (const suffix of ["", "-located"]) {
      const name = sample.id + "-" + engine + suffix + ".txt"
      test(name, () => {
        const log = read(name)
        expect(log.includes(homedir())).toBe(false)
        expect(log.includes(userInfo().username)).toBe(false)
        const items = parseLatexLog(log, { files })
        for (const { path, line, severity, message } of sample.diagnostics) {
          const expected =
            sample.id === "latex-error-missing-image" && engine === "pdfxe"
              ? "Unable to load picture"
              : message
          expect(items).toContainEqual(
            expect.objectContaining({
              ...project(path, line),
              severity,
              message: expect.stringContaining(expected),
            })
          )
        }
        for (const item of items) diagnosticSchema.parse(item)
      })
    }
  }
}

test("nested files, package banners, continuations and returns", () => {
  const log = String.raw`(./main.tex (./a.tex
("./b (2).tex"
Package: mock 2026 (banner)
! Package mock Error: Invalid (option).
(mock)    Try another.
l.8 bla
The option (old) is obsolete.

))
(/tex/latex/some.sty
! Class some Error: Failed.
l.6 text
)
LaTeX Warning: Citation 'x' undefined on input line 12.`
  expect(parseLatexLog(log, context)).toMatchObject([
    {
      ...project("b (2).tex", 8),
      message: "Package mock Error: Invalid (option). Try another.",
      hints: ["The option (old) is obsolete."],
    },
    { file: { in: "toolchain", name: "some.sty" }, range: { line: 6 } },
    { ...project("main.tex", 12), severity: "warning" },
  ])
})

test("byte wraps in a path, UTF-8, and line numbers", () => {
  const wrap = (s: string, width: number) => {
    const bytes = Buffer.from(s)
    return Buffer.concat([
      bytes.subarray(0, width),
      Buffer.from("\n"),
      bytes.subarray(width),
    ])
  }
  for (const width of [6, 7, 8, 11, 20]) {
    const log = wrap("./café notes.tex:1234: bad", width)
    expect(
      parseLatexLog(log, { ...context, maxPrintLine: width })[0]
    ).toMatchObject(project("café notes.tex", 1234))
  }
  const name = "x".repeat(74) + ".tex"
  expect(
    parseLatexLog("(" + name.slice(0, 78) + "\n! Error.\nl.12 text", {
      files: [name],
    })[0]
  ).toMatchObject(project(name, 12))
  expect(
    parseLatexLog("x".repeat(79) + "\nmain.tex:7: Error", context)[0]
  ).toMatchObject(project("main.tex", 7))
})

test("resolves only snapshot paths and hides absolute names in help and errors", () => {
  const items = parseLatexLog(
    String.raw`../main.tex:3: bad '/private/machine/a.tex'
l.3 text
See C:\private\machine\notes.tex

/build/root/a.tex:7: bad
/build/root2/main.tex:8: bad
C:\other\secret\a.tex:9: bad`,
    { ...context, cwd: "src", root: "/build/root" }
  )
  expect(items).toMatchObject([
    project("main.tex", 3),
    project("a.tex", 7),
    { file: { in: "toolchain", name: "main.tex" } },
    { file: { in: "toolchain", name: "a.tex" } },
  ])
  expect(JSON.stringify(items)).not.toMatch(/private|machine|build|secret/)
})

test("deduplicates, reports missing items, boxes, glyphs and fatal stops", () => {
  const log = String.raw`(./main.tex
! LaTeX Error: File 'thing.cls' not found.
l.1
! Package fontspec Error: The font "Some Font" cannot be found.
l.2
Missing character: no é in font cmr!
Missing character: no é in font cmr!
Overfull \hbox (1pt too wide) in paragraph at lines 4--5
Underfull \vbox (badness 10000) has occurred while output is active
! Emergency stop.
 ==> Fatal error occurred, no output PDF file produced!`
  expect(parseLatexLog(log, context)).toMatchObject([
    { missing: { kind: "package", name: "thing.cls" } },
    { missing: { kind: "font", name: "Some Font" } },
    { severity: "warning" },
    { severity: "info", range: { line: 4 } },
    { severity: "info" },
    { severity: "error" },
    { severity: "error" },
  ])
})

// Synthetic Tectonic CLI output following tectonic-typesetting/tectonic discussion 971.
test("Tectonic", () => {
  expect(
    parseLatexLog(
      "warning: main.tex:9: bad cite\nerror: a.tex:4: Undefined control sequence",
      context
    )
  ).toMatchObject([
    { ...project("main.tex", 9), severity: "warning" },
    { ...project("a.tex", 4), severity: "error" },
  ])
})

test("typeout can forge records, including unmatched parentheses and cut-off errors", () => {
  const log = "(./main.tex\n(\n)\n! fake\u0000 <script>\nl.12\n! cut"
  expect(parseLatexLog(log, context)).toMatchObject([
    { file: null, range: null, message: "fake  <script>" },
    { file: null, message: "cut" },
  ])
})

test("caps reports, messages and hints", () => {
  const items = parseLatexLog(
    "! " +
      "a".repeat(10000) +
      "\nl.1\n" +
      Array.from({ length: 300 }, (_, i) => "main.tex:" + i + ": bad").join(
        "\n"
      ),
    context
  )
  expect(items).toHaveLength(201)
  expect(items[0]!.message.length).toBeLessThanOrEqual(4096)
  expect(items.at(-1)!.message).toContain("truncated")
})

test("auxiliary logs", () => {
  const files = ["base.bib", "main.idx"]
  expect(
    parseBibtexLog("Bad field---line 7 of file base.bib\nWarning--empty year", {
      files,
    })
  ).toMatchObject([
    { ...project("base.bib", 7), severity: "error" },
    { severity: "warning" },
  ])
  expect(
    parseBibtexLog(
      "Warning--empty year\nI was expecting a `,' or a `}'\n---line 2 of file base.bib",
      { files }
    )
  ).toMatchObject([
    { severity: "warning" },
    {
      ...project("base.bib", 2),
      severity: "error",
      message: "I was expecting a `,' or a `}'",
    },
  ])
  expect(
    parseBibtexLog(
      "I found no \\citation commands---while reading file main.aux\nI found no \\bibstyle command---while reading file main.aux",
      { files }
    )
  ).toMatchObject([
    { severity: "warning", message: "I found no \\citation commands" },
    { severity: "error", message: "I found no \\bibstyle command" },
  ])
  expect(
    parseBiberLog(
      "[0] Biber.pm:12> ERROR - BibTeX subsystem: file 'base.bib', line 2, syntax error\nWARN - missing key",
      { files }
    )
  ).toMatchObject([
    { ...project("base.bib", 2), severity: "error" },
    { severity: "warning" },
  ])
  expect(
    parseMakeindexLog(
      "!! Input index error (file = main.idx, line = 1):\n   -- Missing arguments",
      { files }
    )
  ).toMatchObject([{ ...project("main.idx", 1), message: "Missing arguments" }])
})

test("arbitrary bytes and cuts of real logs are schema safe", () => {
  let seed = 17
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  for (const name of readdirSync(fixtures)) {
    const bytes = read(name)
    for (let i = 0; i < 10; i++) {
      const noise = Uint8Array.from(
        { length: random() % 300 },
        () => random() % 256
      )
      const log = Buffer.concat([
        bytes.subarray(0, random() % bytes.length),
        noise,
      ])
      for (const item of parseLatexLog(log, context))
        diagnosticSchema.parse(item)
    }
  }
})

test("scans 50 MB without splitting the entire log", () => {
  const text = ("x".repeat(99) + "\n").repeat(500000)
  expect(parseLatexLog(text + "main.tex:23: bad", context)[0]).toMatchObject(
    project("main.tex", 23)
  )
})

test("warning continuations, real help and missing packages", () => {
  const items = parseLatexLog(
    "(./main.tex\nPackage natbib Warning: Citation 'paper'\n(natbib)    undefined on input line 6.\nClass book Warning: bad option on input line 9.",
    context
  )
  expect(items).toMatchObject([
    {
      ...project("main.tex", 6),
      severity: "warning",
      message:
        "Package natbib Warning: Citation 'paper' undefined on input line 6.",
    },
    { ...project("main.tex", 9), severity: "warning" },
  ])
  const error = parseLatexLog(
    read("latex-error-undefined-command-pdf.txt"),
    context
  )[0]!
  expect(error.hints.join(" ")).toContain("The control sequence")
  expect(
    parseLatexLog(read("latex-error-missing-package-pdf.txt"), context)[0]
      ?.missing
  ).toEqual({ kind: "package", name: "unitexnonexistentpkg.sty" })
})

test("a forged opening cannot turn an external file into a project file", () => {
  expect(
    parseLatexLog(
      "(./main.tex\n(/outside/a.tex\n! fake\nl.8\n)\n(./unfinished\n! cut",
      context
    )
  ).toMatchObject([
    { file: { in: "toolchain", name: "a.tex" } },
    { file: null, range: null },
  ])
})

test("timestamps, ratios and TeX line breaks are plain text", () => {
  const log = String.raw`Build started 12:34:56 today
Time 12:34:56: go
Time 12:34: go
test.tex:34:56 today
! Illegal ratio 3 / 4 and/or more here.
! Bad \\ in row (see manual).
README:2: missing
other.sty:5: bad`
  expect(parseLatexLog(log, { files: ["README"] })).toMatchObject([
    { message: "Illegal ratio 3 / 4 and/or more here." },
    { message: String.raw`Bad \\ in row (see manual).` },
    project("README", 2),
    { file: { in: "toolchain", name: "other.sty" }, range: { line: 5 } },
  ])
})

for (const build of ["beamer-xelatex", "acmart-pdflatex", "scrbook-lualatex"]) {
  for (const suffix of ["", "-located"]) {
    const name = build + suffix + ".txt"
    test(name, () => {
      const files = ["chapters/deep/inner.tex", "chapters/one.tex", "main.tex"]
      const log = read(name).toString()
      expect(log).not.toMatch(/(?:^|[({ ])\//m)
      expect(log).not.toContain(userInfo().username)
      const items = parseLatexLog(log, { files })
      const frame = build.startsWith("beamer")
      const lines = frame ? [8, 8, 7] : [3, 3, 4]
      expect(items.filter((item) => item.severity === "error")).toMatchObject(
        files.map((file, i) => ({
          ...project(file, lines[i]! + (frame ? 0 : 1)),
          message: "Undefined control sequence.",
        }))
      )
      for (const [i, key] of ["inner", "one", "main"].entries()) {
        expect(
          items.find((item) => item.message.includes(key + ":none"))
        ).toMatchObject({
          ...project(files[i]!, lines[i]!),
          severity: "warning",
        })
      }
    })
  }
}

test("page marks, package banners and box contents do not change the source", () => {
  const log = String.raw`(./main.tex
Package: example ${"x".repeat(59)}(HO
)
[1{/fonts/test.map}] (./a.tex [2]
LaTeX Font Info: Font shape
(Font)              scaled to size 10.95pt
Overfull \hbox at lines 2--3
\OT1/cmr/m/n/10 ) (./main.tex
 []
LaTeX Warning: inner on input line 4.
Output (one) [3])
LaTeX Warning: outer on input line 5.`
  expect(parseLatexLog(log, context)).toMatchObject([
    { severity: "info" },
    project("a.tex", 4),
    project("main.tex", 5),
  ])
})

test("explicit locations resynchronise later warnings after a forged opening", () => {
  const log =
    "(./main.tex (./a.tex\nmain.tex:2: Bad\nLaTeX Warning: See (one) on input line 3."
  expect(parseLatexLog(log, context)).toMatchObject([
    project("main.tex", 2),
    project("main.tex", 3),
  ])
})

test("unquoted names may contain parentheses", () => {
  expect(
    parseLatexLog("(./main.tex (./b (2).tex\n! bad\nl.8 text", context)[0]
  ).toMatchObject(project("b (2).tex", 8))
})

test("parentheses in prose open and close no file", () => {
  const prose = [
    ":-) smile",
    "[Loading MPS to PDF converter (version 2006.09.02).]",
    "(version 2.09 beta) is old",
    "(see README.md first",
    "a (b",
    "Package fontspec Info: Adjusting the maths setup",
    "(fontspec)             the maths setup (use [no-math] to avoid",
    "(fontspec)             this).",
    "(mypkg)     and here (it stays open",
    "(mypkg)     until the next line)",
    "(/tex/comment.sty\nExcluding comment 'comment') Excluding comment 'CCSXML'",
  ]
  for (const text of [...prose, prose.join("\n")]) {
    const items = parseLatexLog(
      `(./main.tex\n(./a.tex [1]\n${text}\n! Bad.\nl.3 x\n\n) [2]\n! Bad.\nl.4 x`,
      context
    )
    expect(items, text).toMatchObject([
      project("a.tex", 3),
      project("main.tex", 4),
    ])
  }
})

test("LuaTeX breaks lines at 79 or 80 bytes", () => {
  const name = "x".repeat(90) + ".tex"
  const record = `./${name}:12: Undefined control sequence.`
  for (const [banner, width, found] of [
    ["This is LuaHBTeX, Version 1.24.0", 79, true],
    ["This is LuaHBTeX, Version 1.24.0", 80, true],
    ["This is pdfTeX, Version 3.14", 79, true],
    ["This is pdfTeX, Version 3.14", 80, false],
  ] as const) {
    const log = `${banner}\n${record.slice(0, width)}\n${record.slice(width)}`
    for (const input of [log, Buffer.from(log)]) {
      const [item] = parseLatexLog(input, { files: [name] })
      expect(item?.file?.in === "project", `${banner} ${width}`).toBe(found)
    }
  }
})

test("long runs of parentheses take linear time", () => {
  const start = performance.now()
  parseLatexLog((")".repeat(4000) + " x\n").repeat(1000), context)
  expect(performance.now() - start).toBeLessThan(2000)
})

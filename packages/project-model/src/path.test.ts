import { describe, expect, test } from "vitest"

import {
  parseProjectPath,
  pathClashKey,
  projectPath,
  projectPathSchema,
} from "./path.ts"

describe("parseProjectPath", () => {
  test.each([
    "main.tex",
    "chapters/one/intro.tex",
    "论文/第一章.tex",
    "a file (1), final.tex",
    ".latexmkrc",
    ".gitignore",
    "a/-b.tex",
    "console.tex",
    "com10.tex",
    "auxiliary.tex",
    "..a/b..c",
    "👩‍🔬.png",
    "50% & more.png",
    "n".repeat(255),
    // Persian: "books". The invisible U+200C is part of the spelling.
    "\u06a9\u062a\u0627\u0628\u200c\u0647\u0627.tex",
    "a\u200cb.git",
    ".gi\u200ctignore",
    ".g\u200bit",
  ])("accepts %j", (path) => {
    expect(parseProjectPath(path)).toEqual({ ok: true, path })
  })

  test.each([
    ["empty", ["", "a//b", "a/"]],
    ["too-long", ["n".repeat(256), "é".repeat(128), "a/".repeat(300) + "b"]],
    [
      "absolute",
      ["/etc/passwd", "/", "\\\\server\\share", "\\a", "C:\\a", "c:a", "C:/a"],
    ],
    [
      "character",
      [
        "a\\b",
        "a\0b",
        "a\nb",
        "a\x7fb",
        "a\x85b",
        "main.tex:stream",
        "what?.tex",
        "*.tex",
        "<a>",
        'a"b',
        "|ls",
        "a\ud800b",
        "a\u202egnp.exe",
        "a`touch x`.tex",
        "a\u1feftouch x\u1fef.tex",
        "$(id).tex",
      ],
    ],
    ["dot-segment", ["..", ".", "../a", "a/../../b", "./a", "a/."]],
    ["trailing-dot-or-space", ["a.", "a ", "a./b", "...", "a /b", " "]],
    [
      "reserved-name",
      [
        "nul",
        "AUX",
        "aux.tex",
        "a/Con.tar.gz",
        "com1.tex",
        "LPT9",
        "COM¹",
        "aux .tex",
        ".git/config",
        "a/.GIT/hooks/x",
        "GIT~1/config",
        ".g\u200cit/config",
        "a/\ufeff.G\u200diT\u206f/hooks/x",
        ...[
          0x200c, 0x200d, 0x200e, 0x200f, 0x206a, 0x206b, 0x206c, 0x206d,
          0x206e, 0x206f, 0xfeff,
        ].map((code) => `.git${String.fromCodePoint(code)}`),
      ],
    ],
    ["leading-dash", ["-e.tex", "-shell-escape/a.tex"]],
  ])("refuses as %s", (problem, paths) => {
    for (const path of paths) {
      expect([path, parseProjectPath(path)]).toEqual([
        path,
        { ok: false, problem },
      ])
    }
  })

  test("converts to NFC, so one name has one spelling", () => {
    expect(projectPath("re\u0301sume\u0301.tex")).toBe("r\u00e9sum\u00e9.tex")
  })

  test("gives the same answer when repeated", () => {
    // U+0344 has no composed form of its own and turns into two characters.
    const once = projectPath("a\u0344.tex")
    expect(projectPath(once)).toBe(once)
  })
})

test("projectPath throws for a bad path", () => {
  expect(() => projectPath("../a")).toThrow("dot-segment")
})

test("the schema uses the same check", () => {
  expect(projectPathSchema.parse("e\u0301")).toBe("\u00e9")
  const result = projectPathSchema.safeParse("a/../b")
  expect(result.success).toBe(false)
  expect(result.error!.issues[0]!.message).toContain("dot-segment")
})

test("paths that clash on Windows or macOS have equal keys", () => {
  const key = (path: string) => pathClashKey(projectPath(path))
  expect(key("Figures/A.PNG")).toBe(key("figures/a.png"))
  expect(key("STRASSE")).toBe(key("straße"))
  expect(key("ΟΔΟΣ")).toBe(key("οδοσ"))
  expect(key("a.tex")).not.toBe(key("b.tex"))
})

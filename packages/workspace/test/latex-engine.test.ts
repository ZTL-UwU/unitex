import type { ProjectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import { guessMain } from "../src/guess-main.ts"
import { latexHints, latexmkEngine } from "../src/latex-engine.ts"

test.each([
  "% !TeX program = uplatex",
  "\\documentclass{ujarticle}",
  "\\RequireXeTeX",
  "\\RequirePDFTeX",
  "\\ifXeTeX\\else\\errmessage{Requires XeTeX}\\fi",
  "\\pdfoutput=1",
  "\\usepackage{fontspec, xeCJK}",
  "\\RequirePackage{mathspec}",
])("recognizes a different engine in %s", (text) => {
  expect(latexHints(text).needsOther).toBe(true)
})

test.each([
  "\\documentclass{article}",
  "\\usepackage{fontspec, unicode-math}",
  "\\usepackage{iftex}\n\\ifPDFTeX \\pdfoutput=1\\else Unicode\\fi",
  "\\ifPDFTeX\\ifdef{\\a}{b}{c}\\pdfoutput=1\\fi",
  "\\ifPDFTeX\\ifx\\a\\b\\else\\fi\\pdfoutput=1\\fi",
  "% \\RequirePDFTeX",
  "\\begin{document}\n\\verb|\\pdfoutput=1|",
  "\\RequireLuaTeX",
])("leaves portable or LuaLaTeX text alone: %s", (text) => {
  expect(latexHints(text).needsOther).toBe(false)
})

test.each([" ", "[", "%"])(
  "handles five megabytes of %s in incomplete commands",
  (char) => {
    const tail = char.repeat(5 * 1024 * 1024)
    for (const start of [
      "\\usepackage",
      "\\RequirePackage",
      "\\documentclass",
      "\\pdfoutput",
      "\\pdfinfo",
      "\\pdfminorversion",
      "\\pdfgentounicode",
      "\\begin",
      "% !TeX program =",
      "\\ifXeTeX",
      "\\newif",
    ]) {
      expect(latexHints(start + tail).needsOther).toBe(false)
    }
    expect(latexmkEngine("$pdf_mode = " + tail)).toBeUndefined()
    expect(
      latexmkEngine("$pdf_mode=1; $pdflatex='xelatex " + tail)
    ).toBeUndefined()
  },
  15000
)

test.each([
  "\\newif\\ifdraft\n\\pdfoutput=1",
  "\\iffalse text\\fi\\pdfoutput1",
  "\\pdfoutput=1\\ifthenelse{a}{b}{c}",
  "\\iftoggle{draft}{a}{b}\\pdfoutput=1",
  "\\ifmine{a}{b}\\pdfoutput=1",
  "\\ifXeTeX\\ifdef{\\a}{b}{c}\\else\\fi\\pdfoutput=1",
  "\\pdfinfo{",
  "\\pdfminorversion=5",
  "\\input{glyphtounicode}\\pdfgentounicode=1",
  "\\usepackage[pdftex]{graphicx}",
])("detects pdfLaTeX for %s", (text) => {
  expect(latexHints(text)).toMatchObject({
    inferred: "pdflatex",
    needsOther: true,
  })
})

test.each([
  ["$pdf_mode = 1; $pdflatex = 'xelatex %O %S';", "xelatex"],
  ["$pdf_mode = 1; $pdflatex = $command;", undefined],
  ["$pdf_mode = '5'", "xelatex"],
  ["$pdf_mode = 1; $pdf_mode = 4", "lualatex"],
  ["$pdflatex = 'lualatex %O %S'; $pdf_mode=1", "lualatex"],
])("reads literal latexmk settings in %s", (text, engine) =>
  expect(latexmkEngine(text!)).toBe(engine)
)

test.each([
  "inputenc",
  "fontenc",
  "times",
  "mathptmx",
  "helvet",
  "courier",
  "txfonts",
  "pxfonts",
])("keeps legacy package %s on pdfLaTeX only on import", (name) => {
  expect(latexHints("\\usepackage{" + name + "}")).toMatchObject({
    inferred: "pdflatex",
    needsOther: false,
  })
})

test("distinguishes import hints from actual requirements", () => {
  expect(latexHints("\\documentclass{IEEEtran}").inferred).toBe("pdflatex")
  expect(latexHints("\\usepackage{ctex}").inferred).toBe("xelatex")
  expect(
    latexHints("\\ifXeTeX\\usepackage{xeCJK}\\else other\\fi").needsOther
  ).toBe(false)
  expect(latexHints("% !TeX program = pdflatex")).toMatchObject({
    requested: "pdflatex",
    needsOther: false,
  })
})

test("handles five megabytes of repeated commands", () => {
  for (const part of [
    "\\ifx",
    "\\ifx\\fi",
    "\\usepackage[",
    "\\documentclass[",
    "\\pdfoutput ",
  ]) {
    const text = part.repeat((5 * 1024 * 1024) / part.length)
    expect(latexHints(text).needsOther).toBe(false)
    const path = "main.tex" as ProjectPath
    expect(guessMain([{ kind: "text", path, text }])).toBeDefined()
  }
}, 15000)

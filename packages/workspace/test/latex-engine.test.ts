import { expect, test } from "vitest"

import { latexHints } from "../src/latex-engine.ts"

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
  "% \\RequirePDFTeX",
  "\\begin{document}\n\\verb|\\pdfoutput=1|",
  "\\RequireLuaTeX",
])("leaves portable or LuaLaTeX text alone: %s", (text) => {
  expect(latexHints(text).needsOther).toBe(false)
})

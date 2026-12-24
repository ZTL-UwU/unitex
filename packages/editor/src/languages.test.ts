import { describe, expect, test } from "vitest"

import { grammars } from "./grammars.ts"
import { languageOf, languageRules } from "./languages.ts"

test.each([
  ["main.tex", "latex"],
  ["estuary.sty", "latex"],
  ["thesis.cls", "latex"],
  ["references.bib", "bibtex"],
  ["main.typ", "typst"],
  ["chapters/Intro.TEX", "latex"],
  ["a.b/c.typ", "typst"],
  ["plot.py", "python"],
  ["data.yml", "yaml"],
  ["notes.txt", "plaintext"],
  ["figure.gnuplot", "plaintext"],
  // Names without an extension, even if they look like one.
  ["tex", "plaintext"],
  [".tex", "plaintext"],
  ["a.tex/readme", "plaintext"],
])("%s is %s", (path, language) => {
  expect(languageOf(path)).toBe(language)
})

test("every language of a rule has a grammar", () => {
  for (const id of Object.keys(languageRules))
    expect(grammars).toHaveProperty(id)
})

describe("words", () => {
  const words = (id: "latex" | "typst" | "bibtex", text: string) =>
    text.match(new RegExp(languageRules[id]!.wordPattern!, "gu"))

  test("LaTeX commands include the backslash", () => {
    expect(
      words("latex", String.raw`\section*{Été} \alpha_i 4\% \a\b`)
    ).toEqual([
      String.raw`\section*`,
      "Été",
      String.raw`\alpha`,
      "i",
      "4",
      "\\a",
      "\\b",
    ])
  })
  test("Typst names can have hyphens", () => {
    expect(words("typst", "#set par(first-line-indent: 1em) - x")).toEqual([
      "set",
      "par",
      "first-line-indent",
      "1em",
      "x",
    ])
  })
  test("BibTeX keys are one word", () => {
    expect(words("bibtex", "@article{knuth:1984-b, a = 1--2}")).toEqual([
      "@article",
      "knuth:1984-b",
      "a",
      "1",
      "2",
    ])
  })
})

describe("folding of LaTeX", () => {
  const { start, end } = languageRules.latex!.folding!.markers!
  test.each([
    [String.raw`\begin{figure}`, true, false],
    [String.raw`  4\% \begin {a}[b]`, true, false],
    [String.raw`\end{figure}`, false, true],
    [String.raw`text \end{figure} % \begin`, false, true],
    [String.raw`\begin{a} b \end{a}`, false, false],
    [String.raw`% \begin{a}`, false, false],
    [String.raw`% \end{a}`, false, false],
    [String.raw`\beginning{a}`, false, false],
  ])("%s", (line, starts, ends) => {
    expect([start.test(line), end.test(line)]).toEqual([starts, ends])
  })
  test("takes no longer on a long line", () => {
    const line = String.raw`\a\% `.repeat(4000)
    const before = performance.now()
    start.test(line)
    end.test(line)
    expect(performance.now() - before).toBeLessThan(200)
  })
})

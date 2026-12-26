import { expect, test } from "vitest"

import { hasNewReferences } from "../src/edited-references.ts"

const long = Array.from({ length: 200 }, (_, i) => `author-${i}`).join()
const text = (part: string) => `First \\cite{a}.\n\n${part}\n\nLast \\cite{b}.`

test.each([
  ["A \\cite{key}.", "A \\cite{key,other}."],
  ["A \\textcite[see][3]{key}.", "A \\textcite[see][3]{ke}."],
  ["A.", "A.\\index[more]{Main!\\textbf{Sub}}"],
  ["\\sindex[one]{A}", "\\sindex[two]{A}"],
  ["\\bibliographystyle{plain}", "\\bibliographystyle{alpha}"],
  ["\\nocite{*}\n\nMore", "More"],
  ["\\cite{a} \\cite{b}", "\\cite{b} \\cite{a}"],
  [`\\nocite{${long}}`, `\\nocite{${long},more}`],
  ["\\cites[1]{a}[2]{b}", "\\cites[1]{a}[2]{c}"],
  ["\\bibliographyA{refs}", "\\bibliographyA{more}"],
  ["\\cite[see {]}]{a}", "\\cite[see {]}]{b}"],
  // Nothing closes it yet.
  ["{\\cite[a}", "{\\cite[b}"],
  ["\\cite{a", "\\cite{ab"],
])("an edit from %s to %s is for the programs", (before, after) => {
  expect(hasNewReferences(text(before), text(after))).toBe(true)
  expect(hasNewReferences(text(after), text(before))).toBe(true)
})

test.each([
  ["A \\cite{key}.", "Another \\cite{key}."],
  ["A \\cite{key}.", "A \\cite{key}. \\label{key}"],
  ["\\index{A} word", "\\index{A} words"],
  ["A", "A\n\nB"],
  ["\\cite{a} [text]", "\\cite{a} [other]"],
  ["\\cite{a \\} b} text", "\\cite{a \\} b} other"],
  ["{\\cite[a} text", "{\\cite[a} other"],
])("an edit from %s to %s is not", (before, after) => {
  expect(hasNewReferences(text(before), text(after))).toBe(false)
  expect(hasNewReferences(text(after), text(before))).toBe(false)
})

test.each(["\\cite[", "\\cite{", "{\\cite[}"])(
  "5 MB of %j do not hold up typing",
  (part) => {
    const source = part.repeat(5e6 / part.length)
    const start = performance.now()
    hasNewReferences(source, source + "x")
    // It takes about 0.05 seconds, and some computers are slow.
    expect(performance.now() - start).toBeLessThan(500)
  }
)

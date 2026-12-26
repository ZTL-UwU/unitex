import { expect, test } from "vitest"

import { hasNewReferences } from "../src/edited-references.ts"

const text = (part: string) => `First \\cite{a}.\n\n${part}\n\nLast \\cite{b}.`

test.each([
  ["A \\cite{key}.", "A \\cite{key,other}."],
  ["A \\textcite[see][3]{key}.", "A \\textcite[see][3]{ke}."],
  ["A.", "A.\\index[more]{Main!\\textbf{Sub}}"],
  ["\\sindex[one]{A}", "\\sindex[two]{A}"],
  ["\\bibliographystyle{plain}", "\\bibliographystyle{alpha}"],
  ["\\nocite{*}\n\nMore", "More"],
  ["\\cite{a} \\cite{b}", "\\cite{b} \\cite{a}"],
])("an edit from %s to %s is for the programs", (before, after) => {
  expect(hasNewReferences(text(before), text(after))).toBe(true)
  expect(hasNewReferences(text(after), text(before))).toBe(true)
})

test.each([
  ["A \\cite{key}.", "Another \\cite{key}."],
  ["A \\cite{key}.", "A \\cite{key}. \\label{key}"],
  ["\\index{A} word", "\\index{A} words"],
  ["A", "A\n\nB"],
])("an edit from %s to %s is not", (before, after) => {
  expect(hasNewReferences(text(before), text(after))).toBe(false)
  expect(hasNewReferences(text(after), text(before))).toBe(false)
})

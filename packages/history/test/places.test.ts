import type { ProjectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import {
  headingsOf,
  pathsOf,
  readingOrder,
  referencesOf,
} from "../src/places.ts"

const titles = (path: string, text: string) =>
  headingsOf(path, text).map(({ text }) => text)
const names = (path: string, text: string) =>
  referencesOf(path, text).files.map(({ names }) => names[0])

test("finds the headings of LaTeX and Typst", () => {
  const latex = String.raw`\begin{abstract}
\end{abstract}
\section[Short]{A \emph{long} one\label{a}} text
% \section{Not this}
100\% \subsection*{Sure}
\part{}`
  expect(titles("a.tex", latex)).toEqual([
    "Abstract",
    null,
    "A long one",
    "Sure",
  ])
  const typst = "= One <one>\ntext = no\n  == Two\n=no\n"
  expect(titles("a.typ", typst)).toEqual(["One", "Two"])
  expect(titles("a.bib", latex)).toEqual([])
})

test("finds the files that a text uses", () => {
  const latex = String.raw`\documentclass[a4paper]{own}
\usepackage{one, two}
\input intro
\include{part/a} % \input{old}
\includegraphics[width=1cm]{map}
\input{\jobname}
\graphicspath{{pictures/}{more}}
\bibliography{refs}`
  expect(names("main.tex", latex)).toEqual([
    "own.cls",
    "one.sty",
    "two.sty",
    "intro",
    "part/a.tex",
    "map",
    "refs.bib",
  ])
  expect(referencesOf("main.tex", latex).folders).toEqual([
    "pictures/",
    "more/",
  ])

  const typst = `#include "a.typ"
// #include "old.typ"
/* #image("old.png") */
#import "b.typ": x
#import "@preview/cetz:0.3.0"
#image("map.png")
#bibliography(("x.bib", "y.yml"))
https://example.org #read("z.txt")`
  expect(names("main.typ", typst)).toEqual([
    "a.typ",
    "b.typ",
    "map.png",
    "x.bib",
    "y.yml",
    "z.txt",
  ])
})

test("looks where each language looks", () => {
  const [file] = referencesOf("part/a.typ", '#image("../b.png")').files
  expect(pathsOf(file!, "part/a.typ", "", [])).toEqual(["b.png"])
  const [root] = referencesOf("part/a.typ", '#image("/b.png")').files
  expect(pathsOf(root!, "part/a.typ", "", [])).toEqual(["b.png"])
  const [outside] = referencesOf("a.typ", '#image("../b.png")').files
  expect(pathsOf(outside!, "a.typ", "", [])).toEqual([])
})

test("reads a long line only once", () => {
  const texts: [string, string][] = [
    ["a.tex", String.raw`\input{a} `.repeat(20_000)],
    ["a.tex", String.raw`\section{a} \% `.repeat(20_000)],
    ["a.tex", String.raw`\input[`.repeat(20_000)],
    ["a.tex", `${"\\".repeat(100_000)}%\\input{a}`],
    ["a.typ", '#include "a.typ" '.repeat(20_000)],
    // All of it in one comment.
    ["a.tex", `%${String.raw`\input{a} \section{a} `.repeat(40_000)}`],
    ["a.tex", `%${String.raw`\input{a} \section{a} `.repeat(40_000)}\n`],
    ["a.typ", `//${'#include "a.typ" '.repeat(40_000)}\n`],
    ["a.typ", "/*".repeat(100_000)],
  ]
  for (const [path, text] of texts) {
    const start = performance.now()
    headingsOf(path, text)
    referencesOf(path, text)
    // It takes some 20 ms, and took seconds.
    expect(performance.now() - start, text.slice(0, 20)).toBeLessThan(500)
  }
})

test("orders files as one reads them", () => {
  const texts: Record<string, string> = {
    "a.tex": "",
    "main.typ": '#include "z.typ"\n#include "part/b.typ"',
    "part/b.typ": '#import "c.typ"\n#include "../main.typ"',
    "part/c.typ": "",
    "z.typ": "",
  }
  const files = new Map(
    Object.keys(texts).map((path) => [path, { path: path as ProjectPath }])
  )
  const read = (path: string) => referencesOf(path, texts[path]!)
  expect(readingOrder(files, "main.typ", read)).toEqual([
    "main.typ",
    "z.typ",
    "part/b.typ",
    "part/c.typ",
    "a.tex",
  ])
  expect(readingOrder(files, null, read)[0]).toBe("a.tex")
})

// Vitest runs in Node.
declare const performance: { now(): number }

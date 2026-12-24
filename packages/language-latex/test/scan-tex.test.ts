import { describe, expect, test } from "vitest"

import { plainText } from "../src/plain-text.ts"
import { scanTex } from "../src/scan-tex.ts"
import { TexFile, type Label } from "../src/tex-file.ts"

const read = (text: string) => new TexFile(text)
const labels = (text: string) =>
  read(text).labels.map(({ name, kind, about }) => [name, kind, about()])
const names = (list: { name: string }[]) => list.map(({ name }) => name)

describe("labels", () => {
  test("say what they stand for", () => {
    expect(
      labels(String.raw`
\section{Tidal \emph{mixing}}\label{sec:mixing}
\begin{figure}
  \label{fig:early}
  \caption[Short]{Salinity at 4\% depth~\cite{x}\label{fig:in}}
  \label{fig:late}
\end{figure}
\begin{align}
  a &= b \label{eq:a} \\
  c &= \frac{d}{e} \notag \label{eq:c}
\end{align}
\begin{theorem}\label{thm:one}
  Every tide \textbf{turns}.
\end{theorem}
\begin{lstlisting}[language=C, label=lst:main, caption={Main, loop}]
\label{not:this}
\end{lstlisting}
`)
    ).toEqual([
      ["sec:mixing", "Section", "Tidal mixing"],
      ["fig:early", "Figure", "Salinity at 4% depth"],
      ["fig:in", "Figure", "Salinity at 4% depth"],
      ["fig:late", "Figure", "Salinity at 4% depth"],
      ["eq:a", "Equation", "a = b"],
      ["eq:c", "Equation", String.raw`c = \frac{d}{e}`],
      ["thm:one", "Theorem", "Every tide turns."],
      ["lst:main", "Lstlisting", "Main, loop"],
    ])
  })

  test("in comments, verbatim text and definitions are none", () => {
    expect(
      labels(String.raw`
% \label{a}
50\% \label{b} % \label{c}
\verb|\label{d}| \verb*+\label{d}+ \lstinline[language=C]!\label{d}!
\begin{verbatim}
\label{e} \end{itemize}
\end{verbatim}
\begin{comment} \label{f} \end{comment}
\newcommand{\eq}[1]{\begin{equation}\label{#1}\label{g}}
\url{https://example.org/100%25}\label{h}
\\label{i}
`).map(([name]) => name)
    ).toEqual(["b", "h"])
  })
})

test("half-typed text hides nothing that follows", () => {
  for (const broken of [
    "\\ref{fig",
    "\\cite{a, ",
    "\\begin{",
    "\\begin{equ",
    "\\label{",
    "\\newcommand{\\x",
    "\\newcommand",
    "\\caption{Some",
    "\\verb|x",
    "\\verb",
    "\\begin{verbatim}",
    "\\lstinline[",
    "\\url{",
    "}}}",
    "{{{",
    "$",
    "\\",
    "\\bibitem[",
    "\\def",
    "\\usepackage[",
  ]) {
    const file = read(`${broken}\n\n\\section{B}\n\\label{sec:b}\n`)
    expect(names(file.labels), broken).toEqual(["sec:b"])
  }
  expect(read("Text \\").labels).toEqual([])
})

test("finds what a project defines", () => {
  const file = read(String.raw`
\documentclass[11pt]{article}
\usepackage[utf8]{inputenc}
\RequirePackage{amsmath, % formulas
  graphicx}
\newcommand{\salinity}[1]{S_{\mathrm{#1}}}
\newcommand*\R{\mathbb{R}}
\renewcommand{\vec}[2][x]{#1#2}
\NewDocumentCommand{\unitof}{O{m} s m}{x}
\def\pair#1#2{(#1,#2)}
\let\eps\varepsilon
\DeclareMathOperator*{\argmax}{arg\,max}
\DeclarePairedDelimiter\abs{\lvert}{\rvert}
\newlength{\gap}
\newif\ifdraft
\newenvironment{note}[2][x]{\begin{quote}}{\end{quote}}
\newtheorem{lemma}[theorem]{Lemma}
\newtcolorbox{hint}[1]{title=#1}
\definecolor{sea}{HTML}{0088AA}
\newacronym{ctd}{CTD}{Conductivity, temperature, depth}
\graphicspath{{figures/}{img/}}
\input{chapters/a}
\bibliography{refs, more}
`)
  expect(file.classes).toEqual(["article"])
  expect(file.packages).toEqual(["inputenc", "amsmath", "graphicx"])
  expect(file.commands.map(({ name, args }) => name + args)).toEqual([
    "salinity{}",
    "R",
    "vec[]{}",
    "unitof[]{}",
    "pair{}{}",
    "eps",
    "argmax",
    "abs{}",
    "gap",
    "ifdraft",
    "drafttrue",
    "draftfalse",
  ])
  expect(file.environments.map(({ name, args }) => name + args)).toEqual([
    "note[]{}",
    "lemma",
    "hint{}",
  ])
  // The body of a definition opens nothing.
  expect(file.edges).toEqual([])
  expect(file.colors).toMatchObject([{ name: "sea", text: "HTML 0088AA" }])
  expect(file.terms).toMatchObject([
    { name: "ctd", text: "Conductivity, temperature, depth" },
  ])
  expect(file.folders).toEqual(["figures/", "img/"])
  expect(file.files.map(({ path }) => path)).toEqual([
    "chapters/a",
    "refs",
    "more",
  ])
})

test("finds references and citations of every kind", () => {
  const file = read(String.raw`
\ref{a} \eqref{b} \cref{c,d} \crefrange{e}{f} \hyperref[g]{text}
\cite{k} \citep[see][p.~5]{l, m} \textcite{n} \parencites{o}{p} \nocite{*}
\citestyle{plain} \setcitestyle{x}
`)
  expect(file.references).toEqual(["a", "b", "c", "d", "e", "f", "g"])
  expect(file.citations).toEqual(["k", "l", "m", "n", "o", "*"])
})

test("plain text has letters for accents, and no commands", () => {
  expect(plainText(String.raw`{\"O}zg{\"u}r \'{e}t\'e \v{S}k\c c \ss{}`)).toBe(
    "Özgür été Škç ß"
  )
  expect(plainText(String.raw`The {\TeX}book~--- 1\% \textbf{of} it`)).toBe(
    "The TeXbook – 1% of it"
  )
  // Marks that turn the direction of what stands behind them.
  expect(plainText("a\u202eb\u2066c")).toBe("a b c")
})

/** Repeatable, so that a failure can be looked at. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }
}

/** With what the labels say, in place of the functions that say it. */
const seen = (list: readonly object[]) =>
  list.map((item) =>
    "about" in item ? { ...item, about: (item as Label).about() } : item
  )

test("an edited file reads as if it were new", () => {
  const pieces = [
    "\\section{One}\n",
    "\\label{a}",
    "\\begin{figure}\n",
    "\\end{figure}\n",
    "\\caption{Text}",
    "\\begin{verbatim}\n",
    "\\end{verbatim}\n",
    "% comment\n",
    "\n",
    "\n\n",
    "{",
    "}",
    "\\",
    "%",
    "\\newcommand{\\x}[1]{y}\n",
    "\\cite{k, l}",
    "\\verb|",
    "Words that fill the line up. ".repeat(20) + "\n",
    "Words ".repeat(300) + "\n",
  ]
  for (let seed = 1; seed <= 60; seed++) {
    const next = random(seed)
    let text = Array.from(
      { length: 200 },
      () => pieces[next(pieces.length)]!
    ).join("")
    const file = new TexFile(text)
    for (let step = 0; step < 25; step++) {
      const at = next(text.length + 1)
      const removed = next(3) === 0 ? next(3000) : next(3)
      const added = next(4) === 0 ? "" : pieces[next(pieces.length)]!
      text = text.slice(0, at) + added + text.slice(at + removed)
      file.update(text)
      const fresh = new TexFile(text)
      for (const key of ["labels", "edges", "verbatim", "commands"] as const) {
        expect(seen(file[key]), `seed ${seed}, step ${step}: ${key}`).toEqual(
          seen(fresh[key])
        )
      }
    }
  }
})

test("an end far behind changes what comes before it", () => {
  const filler = "Words that fill the line up.\n".repeat(600)
  const start = `\\begin{verbatim}\n\\label{a}\n${filler}`
  const file = new TexFile(start + filler)
  expect(names(file.labels)).toEqual(["a"])
  file.update(`${start}\\end{verbatim}\n${filler}`)
  expect(names(file.labels)).toEqual([])

  // The brace is typed in another block than the caption, wherever that is.
  for (let lines = 100; lines < 160; lines++) {
    const before = "Words that fill the line up.\n".repeat(lines)
    const open = `\\begin{figure}\n${before}\\caption{One\n${before.slice(0, 1500)}`
    const end = `\\label{b}\n\\end{figure}\n${filler}`
    const file = new TexFile(`${open} ${end}`)
    file.update(`${open}}${end}`)
    expect(file.labels[0]!.about(), String(lines)).toMatch(/^One Words/)
  }
})

test("a key in a long file reads only what is around it", () => {
  const text = "\\section{A}\\label{a}\nWords and more words.\n".repeat(5000)
  expect(scanTex(text).length).toBeGreaterThan(20)
  const middle = 100_000
  const blocks = scanTex(
    text,
    middle - (middle % 43),
    (at) => at > middle + 9000
  )
  expect(blocks.length).toBeLessThan(5)
})

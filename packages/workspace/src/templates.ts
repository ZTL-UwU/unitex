import type { NewProject, Target } from "@unitex/project-model"

export type Language = Target["language"]

/**
 * What new projects need: the engines that run in the browser, so that anyone
 * can build them exactly.
 */
const targets: Record<Language, Target> = {
  latex: { language: "latex", engine: "xelatex", texlive: "2026" },
  typst: { language: "typst", version: "0.15.1" },
}

/** The versions to offer, best first. */
export const targetVersions = {
  latex: ["2026", "2025", "2024", "2023", "2022"],
  typst: ["0.15.1"],
}

export const defaultTarget = (language: Language): Target => targets[language]

const references = `@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The {TeXbook}},
  publisher = {Addison-Wesley},
  year      = {1984},
}
`

const latex = (title: string) => String.raw`\documentclass[11pt]{article}

\usepackage[margin=2.5cm]{geometry}
\usepackage{amsmath}
\usepackage{graphicx}
\usepackage{hyperref}

\title{${title}}
\author{Your name}
\date{\today}

\begin{document}

\maketitle

\section{Introduction}

Start writing here. A blank line starts a new paragraph. Cite a source with
\cite{knuth1984}, and add others in \texttt{references.bib}.

\section{Results}
\label{sec:results}

Equation~\ref{eq:sum} has a number, so that you can refer to it:
\begin{equation}
  \sum_{k=1}^{n} k = \frac{n(n+1)}{2}.
  \label{eq:sum}
\end{equation}

\begin{itemize}
  \item A list item
  \item Another one
\end{itemize}

\bibliographystyle{plain}
\bibliography{references}

\end{document}
`

const typst = (title: string) => `#let title = ${title}

#set document(title: title)
#set page(margin: 2.5cm, numbering: "1")
#set text(size: 11pt, lang: "en")
#set par(justify: true)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")

#align(center)[
  #text(size: 17pt, weight: "bold", title)

  Your name \\
  #datetime.today().display("[day padding:none] [month repr:long] [year]")
]

= Introduction

Start writing here. A blank line starts a new paragraph. Cite a source with
@knuth1984, and add others in \`references.bib\`.

= Results <results>

@sum has a number, so that you can refer to it:
$ sum_(k=1)^n k = (n(n + 1)) / 2 $ <sum>

- A list item
- Another one

#bibliography("references.bib")
`

/** A short article that builds and shows the basics of the language. */
export function newProject(name: string, language: Language): NewProject {
  const [main, text] =
    language === "latex"
      ? ["main.tex", latex(escapeLatex(name))]
      : ["main.typ", typst(typstString(name))]
  return {
    target: defaultTarget(language),
    main,
    files: [
      { path: main, text },
      { path: "references.bib", text: references },
    ],
  }
}

function escapeLatex(text: string): string {
  const words: Record<string, string> = {
    "\\": String.raw`\textbackslash{}`,
    "~": String.raw`\textasciitilde{}`,
    "^": String.raw`\textasciicircum{}`,
  }
  return text.replace(/[\\~^{}#$%&_]/g, (char) => words[char] ?? `\\${char}`)
}

const typstString = (text: string) =>
  `"${text.replace(/[\\"]/g, (char) => `\\${char}`)}"`

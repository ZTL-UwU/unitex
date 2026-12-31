import { compilerDriverContract } from "@unitex/compiler-api/contract"
import { projectPath } from "@unitex/project-model"
import { describe, test } from "vitest"

import { createDriver, projectOf, write } from "./setup.ts"

const main = String.raw`\documentclass{article}
\newcommand{\greeting}{Good morning}
\begin{document}
\section{Start}\label{start}
\greeting, this is a paragraph with some words in it.

\input{parts/second}
\end{document}
`
const second = String.raw`\newpage
\section{End}
It began on page~\pageref{start}.
`
const broken = second.replace("It began", String.raw`It \nosuchcommand began`)
const path = projectPath("parts/second.tex")

describe("the driver contract", () => {
  const cases = compilerDriverContract({
    createDriver: () => Promise.resolve(createDriver()),
    project: projectOf({ "main.tex": main, [path]: second }),
    broken: { changes: write({ [path]: broken }), at: { path, line: 3 } },
    methods: ["sourceToPage", "pageToSource", "commands", "prepare"],
    visible: { path: projectPath("main.tex"), line: 5 },
    command: "greeting",
  })
  for (const { name, run } of cases) test.concurrent(name, run)
})

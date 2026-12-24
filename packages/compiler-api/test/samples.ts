import {
  projectPath,
  type FileChange,
  type ProjectSnapshot,
} from "@unitex/project-model"

import type { BuildOptions } from "../src/index.ts"

export const main = projectPath("main.tex")

export const write = (text: string, path = main): FileChange => ({
  type: "write",
  path,
  content: { kind: "text", text },
})

export const latexText =
  "\\newcommand{\\half}[2][x]{}\nHello\n\\newpage\nSecond page"

export const latexProject = (text = latexText): ProjectSnapshot => ({
  requirement: { language: "latex", engine: "pdflatex", texlive: "2026", main },
  files: [{ path: main, content: { kind: "text", text } }],
})

export const typstMain = projectPath("main.typ")

export const typstProject = (): ProjectSnapshot => ({
  requirement: { language: "typst", version: "0.14.2", main: typstMain },
  files: [
    {
      path: typstMain,
      content: { kind: "text", text: "Hello\n#pagebreak()\nSecond page" },
    },
  ],
})

export const options: BuildOptions = {
  shellEscape: false,
  clean: false,
  timeoutMs: 1000,
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = []
  for await (const item of items) all.push(item)
  return all
}

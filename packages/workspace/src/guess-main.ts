import type { ImportedFile, ProjectPath, Target } from "@unitex/project-model"

import { latexHints, latexmkEngine } from "./latex-engine.ts"
import { defaultTarget } from "./templates.ts"

export interface Guess {
  main: ProjectPath
  target: Target
  /** Without a class, so it is most likely part of another file. */
  isFragment: boolean
}

const FRAGMENT = -100

/** Which file of an imported project to build, and for what. */
export function guessMain(files: readonly ImportedFile[]): Guess | null {
  let best: { main: ProjectPath; text: string; score: number } | null = null
  for (const file of files) {
    if (file.kind !== "text") continue
    const score = scoreOf(file.path, file.text)
    if (score === null || (best && best.score >= score)) continue
    best = { main: file.path, text: file.text, score }
  }
  if (!best) return null
  const { main, text } = best
  const isFragment = best.score === FRAGMENT
  if (/\.typ$/i.test(main)) {
    return { main, target: defaultTarget("typst"), isFragment }
  }
  const { requested, inferred } = latexHints(text)
  const rc = files.find(
    ({ path }) => path === "latexmkrc" || path === ".latexmkrc"
  )
  const configured = rc?.kind === "text" ? latexmkEngine(rc.text) : undefined
  const engine = requested ?? configured ?? inferred
  const target = defaultTarget("latex")
  return {
    main,
    isFragment,
    target:
      engine && target.language === "latex" ? { ...target, engine } : target,
  }
}

/** Higher is more likely. Null for a file that is no document. */
function scoreOf(path: ProjectPath, text: string): number | null {
  const isLatex = /\.(tex|ltx)$/i.test(path)
  if (!isLatex && !/\.typ$/i.test(path)) return null
  let score = 0
  if (isLatex) {
    if (!/^[^%\n]*\\documentclass\b/m.test(text)) return FRAGMENT
    if (/^[^%\n]*\\begin\s*\{document\}/m.test(text)) score += 20
    // The subfiles package gives chapters a class too.
    if (/\\documentclass\s*(?:\[[^\]\\]*\]\s*)?\{subfiles\}/.test(text))
      score -= 15
  }
  if (/(^|\/)main\.\w+$/i.test(path)) score += 10
  // In the root folder rather than in one for templates or examples.
  return score - 5 * (path.split("/").length - 1)
}

import type { ImportedFile, ProjectPath, Target } from "@unitex/project-model"

import { defaultTarget, targetVersions } from "./templates.ts"

/** Which file of an imported project to build, and for what. */
export function guessMain(
  files: readonly ImportedFile[]
): { main: ProjectPath; target: Target } | null {
  let best: { main: ProjectPath; target: Target; score: number } | null = null
  for (const file of files) {
    if (file.kind !== "text") continue
    const score = scoreOf(file.path, file.text)
    if (score === null || (best && best.score >= score)) continue
    best = { main: file.path, target: targetOf(file.path, file.text), score }
  }
  return best && { main: best.main, target: best.target }
}

/** Higher is more likely. Null for a file that is no document. */
function scoreOf(path: ProjectPath, text: string): number | null {
  const isLatex = /\.(tex|ltx)$/i.test(path)
  if (!isLatex && !/\.typ$/i.test(path)) return null
  let score = 0
  if (isLatex) {
    if (!/^[^%\n]*\\documentclass\b/m.test(text)) return -100
    if (/^[^%\n]*\\begin\s*\{document\}/m.test(text)) score += 20
    // The subfiles package gives chapters a class too.
    if (/\\documentclass\s*(\[[^\]]*\])?\s*\{subfiles\}/.test(text)) score -= 15
  }
  if (/(^|\/)main\.\w+$/i.test(path)) score += 10
  // In the root folder rather than in one for templates or examples.
  return score - 5 * (path.split("/").length - 1)
}

function targetOf(path: ProjectPath, text: string): Target {
  if (/\.typ$/i.test(path)) return defaultTarget("typst")
  // What most documents are written for, unless they say otherwise.
  const target = {
    language: "latex",
    engine: "pdflatex",
    texlive: targetVersions.latex[0]!,
  } as const
  // "% !TeX program = xelatex", as other editors read it.
  const magic = /^%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*(\w+)/im.exec(text)?.[1]
  const asked = (["pdflatex", "xelatex", "lualatex"] as const).find(
    (engine) => engine === magic?.toLowerCase()
  )
  if (asked) return { ...target, engine: asked }
  const packages = /^[^%\n]*\\usepackage\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/gm
  const names = [...text.matchAll(packages)].flatMap(([, list]) =>
    list!.split(",").map((name) => name.trim())
  )
  if (names.some((name) => /^lua|^emoji$/.test(name))) {
    return { ...target, engine: "lualatex" }
  }
  const needsXetex = ["fontspec", "unicode-math", "xeCJK", "mathspec"]
  return names.some((name) => needsXetex.includes(name)) ||
    /\\documentclass\s*(\[[^\]]*\])?\s*\{ctex\w+\}/.test(text)
    ? { ...target, engine: "xelatex" }
    : target
}

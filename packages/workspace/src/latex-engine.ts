import type { LatexEngine } from "@unitex/project-model"

/** Read literal assignments only. Never run an imported latexmkrc. */
export function latexmkEngine(text: string): LatexEngine | undefined {
  const modes = { "1": "pdflatex", "4": "lualatex", "5": "xelatex" } as const
  const assignment = /^[ \t]*\$pdf_mode\s*=\s*([145])\s*;/gm
  const mode = [...text.matchAll(assignment)].at(-1)?.[1]
  return modes[mode as keyof typeof modes]
}

/** Only the main file. Stop before examples in the body of the document. */
export function latexHints(text: string) {
  const magic =
    /^[ \t]*%[ \t]*![ \t]*TeX[ \t]+(?:TS-)?program[ \t]*=[ \t]*(\w+)/im
      .exec(text)?.[1]
      ?.toLowerCase()
  const requested = (["pdflatex", "xelatex", "lualatex"] as const).find(
    (engine) => engine === magic
  )
  const preamble = text
    .replace(/(?<!\\)%[^\n]*/g, "")
    .split(/\\begin\s*\{document\}/, 1)[0]!
  const packages =
    /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g
  const names = [...preamble.matchAll(packages)].flatMap(([, list]) =>
    list!.split(",").map((name) => name.trim())
  )
  // A conditional with a portable alternative is not a requirement.
  const pdf =
    /\\RequirePDFTeX\b/.test(preamble) ||
    (!/\\if\w+/.test(preamble) && /\\pdfoutput\s*=?\s*[01]/.test(preamble))
  const xe =
    /\\RequireXeTeX\b/.test(preamble) ||
    names.some((name) => ["xeCJK", "mathspec", "xltxtra"].includes(name))
  const other =
    /^(?:u?platex|latex)$/.test(magic ?? "") ||
    /\\(?:Requireu?pTeX|documentclass\s*(?:\[[^\]]*\])?\s*\{u?j(?:article|book|report)\})/.test(
      preamble
    )
  const inferred = pdf
    ? "pdflatex"
    : xe
      ? "xelatex"
      : names.some((name) => /^lua|^emoji$/.test(name))
        ? "lualatex"
        : names.some((name) => ["fontspec", "unicode-math"].includes(name)) ||
            /\\documentclass\s*(\[[^\]]*\])?\s*\{ctex\w+\}/.test(preamble)
          ? "xelatex"
          : undefined
  return {
    requested,
    inferred,
    needsOther:
      pdf || xe || other || requested === "pdflatex" || requested === "xelatex",
  } as const
}

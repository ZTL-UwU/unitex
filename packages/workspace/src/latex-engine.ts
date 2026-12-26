import type { LatexEngine } from "@unitex/project-model"

function supported(name?: string): LatexEngine | undefined {
  return name === "pdflatex" || name === "xelatex" || name === "lualatex"
    ? name
    : undefined
}

/** Read literal assignments only. Never run an imported latexmkrc. */
export function latexmkEngine(text: string): LatexEngine | undefined {
  let mode: string | undefined
  let program: LatexEngine | undefined = "pdflatex"
  for (const line of text.split("\n")) {
    for (const statement of line.split("#", 1)[0]!.split(";")) {
      const assignment = /^\$(pdf_mode|pdflatex)\s*=([\s\S]*)$/.exec(
        statement.trim()
      )
      if (!assignment) continue
      const value = assignment[2]!.trim()
      if (assignment[1] === "pdf_mode") {
        mode = /^(["']?)([145])\1$/.exec(value)?.[2]
      } else {
        program = supported(/^(["'])(\w+)(?:\s[^"'$]*)?\1$/.exec(value)?.[2])
      }
    }
  }
  return mode === "1"
    ? program
    : mode === "4"
      ? "lualatex"
      : mode === "5"
        ? "xelatex"
        : undefined
}

// Ignore engine-specific alternatives. A declaration introduces a switch,
// and ifthenelse takes arguments instead of ending at a matching fi.
function unconditional(text: string) {
  const tokens = /\\(?:newif\s*\\if[a-zA-Z@]+|if(?!thenelse\b)[a-zA-Z@]*|fi\b)/g
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (const match of text.matchAll(tokens)) {
    if (match[0].startsWith("\\newif")) continue
    if (match[0] === "\\fi") {
      if (depth && --depth === 0) start = match.index + match[0].length
    } else if (depth++ === 0) {
      parts.push(text.slice(start, match.index))
    }
  }
  if (!depth) parts.push(text.slice(start))
  return parts.join("\n")
}

const oldPackages = new Set([
  "inputenc",
  "fontenc",
  "times",
  "mathptmx",
  "helvet",
  "courier",
  "txfonts",
  "pxfonts",
])

/** Only the main file. Stop before examples in the body of the document. */
export function latexHints(text: string) {
  const end = /^[^%\n]*?\\begin\s*\{document\}/m.exec(text)
  const header = end ? text.slice(0, end.index + end[0].length) : text
  const magic =
    /^[ \t]*%[ \t]*![ \t]*TeX[ \t]+(?:TS-)?program[ \t]*=[ \t]*(\w+)/im
      .exec(header)?.[1]
      ?.toLowerCase()
  const requested = supported(magic)
  const preamble = header.replace(/(?<!\\)%[^\n]*/g, "")
  const plain = unconditional(preamble)
  const packages =
    /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]\\]*)\]\s*)?\{([^}\\]*)\}/g
  const names: string[] = []
  let pdfDriver = false
  for (const [, options, list] of plain.matchAll(packages)) {
    for (const name of list!.split(",")) names.push(name.trim())
    if (options?.split(",").some((option) => option.trim() === "pdftex"))
      pdfDriver = true
  }
  const cls =
    /\\documentclass\s*(?:\[[^\]\\]*\]\s*)?\{(\w+)\}/.exec(plain)?.[1] ?? ""
  const check =
    /\\if(PDFTeX|XeTeX)\b[^\\]*\\else\s*\\(?:PackageError|errmessage|ClassError)\b/.exec(
      preamble
    )?.[1]
  const pdf =
    pdfDriver ||
    check === "PDFTeX" ||
    /\\(?:RequirePDFTeX\b|pdfinfo\s*\{|pdf(?:output|minorversion|gentounicode)\s*(?:=\s*)?\d)/.test(
      plain
    )
  const xe =
    check === "XeTeX" ||
    /\\RequireXeTeX\b/.test(plain) ||
    names.some((name) => ["xeCJK", "mathspec", "xltxtra"].includes(name))
  // A supported magic comment has already been applied on import. The saved
  // target wins after a change. Other engines cannot be stored as targets.
  const other =
    /^(?:u?platex|latex)$/.test(magic ?? "") ||
    /\\Requireu?pTeX\b/.test(plain) ||
    /^u?j(?:article|book|report)$/.test(cls)
  let inferred: LatexEngine | undefined
  if (pdf) inferred = "pdflatex"
  else if (xe) inferred = "xelatex"
  else if (names.some((name) => /^lua|^emoji$/.test(name)))
    inferred = "lualatex"
  else if (
    names.some((name) => ["fontspec", "unicode-math", "ctex"].includes(name)) ||
    cls.startsWith("ctex")
  )
    inferred = "xelatex"
  else if (cls === "IEEEtran" || names.some((name) => oldPackages.has(name)))
    inferred = "pdflatex"
  return { requested, inferred, needsOther: pdf || xe || other }
}

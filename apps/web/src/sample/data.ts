import type {
  ComputerCompiler,
  Connection,
  EngineOption,
  Person,
  ProjectFile,
} from "@unitex/app-ui"
import type { Diagnostic, MissingItem } from "@unitex/compiler-api"
import { projectPath } from "@unitex/project-model"
import { cursorColors } from "@unitex/ui/lib/cursor-colors"

/** Everything the sample page shows. All of it is made up. */

export const projectName = "Tidal mixing in shallow estuaries"
export const target = "LuaLaTeX, TeX Live 2026"

const toFiles = (paths: string[]): ProjectFile[] =>
  paths.map((path) => ({ id: path, path }))

export const files = toFiles([
  "main.tex",
  "references.bib",
  "estuary.sty",
  "chapters/introduction.tex",
  "chapters/methods.tex",
  "chapters/results.tex",
  "chapters/discussion.tex",
  "figures/salinity.pdf",
  "figures/station-map.png",
])
export const openFiles = files.filter(({ path }) =>
  ["main.tex", "chapters/methods.tex", "references.bib"].includes(path)
)

const longName =
  "salinity-and-temperature-profiles-spring-neap-cycle-station-04-revised-b.tex"
const deepFolder =
  "appendix/raw/2026/spring/north-channel/station-04/profiles/corrected"
export const manyFiles = [
  ...files,
  ...toFiles([
    `${deepFolder}/${longName}`,
    `${deepFolder}/${longName.replace("-b.tex", "-a.tex")}`,
    `${deepFolder}/readme.txt`,
    "appendix/raw/2026/autumn/notes.tex",
    "appendix/methods.tex",
    ...Array.from({ length: 24 }, (_, i) => `figures/profile-${i + 1}.pdf`),
  ]),
]
export const deepFile = `${deepFolder}/${longName}`
export const manyOpenFiles = manyFiles.filter(
  ({ path }) => path.endsWith(".tex") || path.endsWith(".bib")
)

export const people: Person[] = [
  "Ines Moreau",
  "Tomás Rivera",
  "Aiko Tanaka",
  "Samuel Osei",
  "Lena Brandt",
  "Ravi",
].map((name, i) => ({
  id: name,
  name,
  color: cursorColors[i]!,
  isReader: i === 3,
  file: i === 5 ? null : { id: "main.tex", path: "main.tex" },
}))

const texyon: EngineOption = {
  id: "texyon",
  name: "Texyon",
  place: "browser",
  match: "approximate",
}
const latexmk: EngineOption = {
  id: "latexmk",
  name: "latexmk",
  place: "local",
  match: "exact",
}
const serverLatexmk: EngineOption = {
  id: "server",
  name: "latexmk",
  place: "server",
  match: "exact",
}
export const engines = [texyon, latexmk, serverLatexmk]
export const enginesWithoutExact = [
  texyon,
  { ...latexmk, unavailable: "not installed" },
  { ...serverLatexmk, unavailable: "not set up" },
]
export const otherEngine = serverLatexmk

const inFile = (path: string, line: number) => ({
  file: { in: "project" as const, path: projectPath(path) },
  range: { line },
})
export const warnings: Diagnostic[] = [
  {
    severity: "warning",
    message: "Reference `fig:salinity' on page 2 undefined",
    ...inFile("chapters/methods.tex", 18),
    hints: [],
  },
  {
    severity: "warning",
    message: "Overfull \\hbox (12.4pt too wide) in paragraph at lines 9--14",
    ...inFile("chapters/introduction.tex", 9),
    hints: [],
  },
]
export const errors: Diagnostic[] = [
  {
    severity: "error",
    message: "Undefined control sequence \\salinty",
    file: { in: "project", path: projectPath("chapters/methods.tex") },
    range: { line: 11, column: 32 },
    hints: ["Did you mean \\salinity?"],
  },
  {
    severity: "error",
    message: "Environment table* undefined",
    file: { in: "toolchain", name: "estuary-tables.sty" },
    range: { line: 40 },
    hints: [],
  },
  ...warnings,
]
export const manyProblems: Diagnostic[] = [
  ...errors,
  ...Array.from({ length: 180 }, (_, i): Diagnostic => {
    const path = files[3 + (i % 4)]!.path
    return i % 9 === 0
      ? {
          severity: "info",
          message: `Font shape \`T1/lmr/m/sc' in size <${8 + (i % 5)}> not available, size <${9 + (i % 5)}> substituted`,
          file: null,
          range: null,
          hints: [],
        }
      : {
          severity: "warning",
          message: `Overfull \\hbox (${(i * 1.7 + 0.6).toFixed(1)}pt too wide) in paragraph at lines ${i + 4}--${i + 9}`,
          ...inFile(path, i + 4),
          hints: [],
        }
  }),
]

export const missingPackage: MissingItem[] = [
  { kind: "package", name: "siunitx" },
]
export const missingSeveral: MissingItem[] = [
  { kind: "package", name: "siunitx" },
  { kind: "package", name: "tikz-cd" },
  { kind: "font", name: "Source Han Serif" },
]
export const missingToolchain: MissingItem[] = [
  { kind: "toolchain", name: "TeX Live 2026" },
]

export const computerCompilers: ComputerCompiler[] = [
  {
    id: "latexmk",
    name: "latexmk",
    language: "latex",
    state: { is: "missing", programs: ["latexmk", "pdflatex"] },
  },
  {
    id: "tectonic",
    name: "Tectonic",
    language: "latex",
    state: { is: "broken", detail: "tectonic: Ended with 127" },
  },
  {
    id: "typst",
    name: "Typst",
    language: "typst",
    state: { is: "found", version: "0.15.1" },
  },
]

export const connections: Connection[] = ["offline", "reconnecting"]

export const typstTarget = "Typst 0.15"
export const typstFiles = toFiles([
  "main.typ",
  "estuary.typ",
  "references.bib",
  "figures/salinity.pdf",
])
export const typstEngines: EngineOption[] = [
  { id: "typst", name: "Typst", place: "browser", match: "exact" },
]
export const typstErrors: Diagnostic[] = [
  {
    severity: "error",
    message: "unknown variable: salinty",
    file: { in: "project", path: projectPath("main.typ") },
    range: { line: 13, column: 33, endLine: 13, endColumn: 40 },
    hints: ["a similar name exists: `salinity`"],
  },
]

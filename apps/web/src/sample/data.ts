import type {
  Connection,
  EngineOption,
  Person,
  ProjectFile,
} from "@unitex/app-ui"
import type { Diagnostic, MissingItem } from "@unitex/compiler-api"
import { projectPath } from "@unitex/project-model"

/** Everything the sample page shows. All of it is made up. */

export const projectName = "Tidal mixing in shallow estuaries"
export const target = "pdfLaTeX, TeX Live 2026"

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
  { id: "1", name: "Ines Moreau", color: 1 },
  { id: "2", name: "Tomás Rivera", color: 2 },
  { id: "3", name: "Aiko Tanaka", color: 3 },
  { id: "4", name: "Samuel Osei", color: 4 },
  { id: "5", name: "Lena Brandt", color: 5 },
  { id: "6", name: "Ravi", color: 6 },
]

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
    ...inFile("chapters/methods.tex", 11),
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

export const connections: Connection[] = ["offline", "reconnecting"]

/** Numbers of the lines that the sample editor marks. */
export const marks = { error: 11, cursor: 6, selection: 14 }
export const source = String.raw`\section{Methods}
\label{sec:methods}

We measured salinity and temperature at six stations along the
north channel during one spring tide and one neap tide in 2026.
Each station was visited every 45 minutes for 13 hours, which
covers a full semidiurnal cycle.

\subsection{Mixing efficiency}
% TODO: check the sign convention against the 2025 cruise
The buoyancy flux follows from \salinty{} and the shear as
\begin{equation}
  \Gamma = \frac{B}{\varepsilon}, \qquad
  B = -\frac{g}{\rho_0}\,\overline{w'\rho'},
  \label{eq:gamma}
\end{equation}
where $\varepsilon$ is the dissipation rate. Profiles are shown in
Figure~\ref{fig:salinity}, with the stations ordered from the mouth
of the estuary to its head.

\begin{figure}
  \centering
  \includegraphics[width=\linewidth]{figures/salinity.pdf}
  \caption{Salinity at mid depth over one tidal cycle.}
  \label{fig:salinity}
\end{figure}

Casts closer than two metres to the bed were left out, because the
sensor cage disturbs the flow there. This removes 4\% of all data and
does not change the tidal mean.
`

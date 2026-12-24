/**
 * Environments, in our own words. `$1` and so on are the places to fill in, in
 * order, and `$0` is where the caret ends up. Without a body, the caret goes
 * on a line of its own.
 */
export interface EnvironmentInfo {
  name: string
  /** The package that has it. None for LaTeX itself. */
  from?: string
  about: string
  /** Behind `\begin{name}`. */
  args?: string
  /** Lines between begin and end. */
  body?: string
}

const lines = (from: string | undefined, text: string): EnvironmentInfo[] =>
  text
    .trim()
    .split("\n")
    .map((line) => {
      const [, name, args, about] = /^(\S+?)((?:\{.*\}|\[.*\])?) (.*)$/.exec(
        line
      )!
      return { name: name!, from, about: about!, ...(args && { args }) }
    })

/** With pictures, if there is a package for them. */
export const figureBody = String.raw`\centering
\includegraphics[width=0.8\linewidth]{$1}
\caption{$2}
\label{fig:$3}`
const floatBody = String.raw`\centering
$1
\caption{$2}
\label{fig:$3}`
const tableBody = String.raw`\centering
\caption{$1}
\label{tab:$2}
\begin{tabular}{$3}
	$0
\end{tabular}`
const item = String.raw`\item $0`

export const environments: EnvironmentInfo[] = [
  { name: "itemize", about: "List with bullets", body: item },
  { name: "enumerate", about: "Numbered list", body: item },
  { name: "equation", about: "Numbered formula" },
  {
    name: "figure",
    about: "Figure with a caption, placed where it fits",
    args: "[htbp]",
    body: floatBody,
  },
  {
    name: "table",
    about: "Table with a caption, placed where it fits",
    args: "[htbp]",
    body: tableBody,
  },
  {
    name: "tabular",
    about: "Rows and columns, such as {lcr}",
    args: "{$1}",
  },
  { name: "align", from: "amsmath", about: "Numbered formulas, aligned at &" },
  { name: "center", about: "Centred text" },
  {
    name: "description",
    about: "List with a word before each entry",
    body: String.raw`\item[$1] $0`,
  },
  { name: "document", about: "The text of the document" },
  { name: "abstract", about: "Summary at the start" },
  {
    name: "figure*",
    about: "Figure over both columns",
    args: "[htbp]",
    body: floatBody,
  },
  {
    name: "table*",
    about: "Table over both columns",
    args: "[htbp]",
    body: tableBody,
  },
  ...lines(
    undefined,
    `
quote Short quotation
quotation Longer quotation, with indents
verse Poem
verbatim Text exactly as typed
minipage{$1} Small page within the page
array{$1} Rows and columns in a formula
flushleft Text aligned to the left
flushright Text aligned to the right
titlepage Title page of your own
thebibliography{99} References written by hand
tabbing Columns set with tab stops
tabular*{$1}{$2} Table of a given width
equation* Formula without a number
displaymath Formula without a number
eqnarray Old form of align. Better use align
picture Simple drawing
filecontents{$1} Writes a file
sloppypar Paragraph with looser lines`
  ),
  ...lines(
    "amsmath",
    `
align* Formulas aligned at &, without numbers
gather Numbered formulas, centred
gather* Centred formulas without numbers
multline Long formula over several lines
multline* Long formula over several lines, without a number
split Formula over several lines with one number
aligned Aligned lines within a formula
gathered Centred lines within a formula
alignat{$1} As align, with own distances
flalign As align, over the full width
cases Different cases, with a brace
matrix Matrix without brackets
pmatrix Matrix in parentheses
bmatrix Matrix in square brackets
Bmatrix Matrix in braces
vmatrix Matrix between bars
Vmatrix Matrix between double bars
smallmatrix Small matrix within text
subequations Formulas numbered 1a, 1b and so on`
  ),
  ...lines("mathtools", `dcases As cases, with large formulas`),
  ...lines("amsthm", `proof Proof, with an end mark`),
  {
    name: "subfigure",
    from: "subcaption",
    about: "Part of a figure",
    args: String.raw`{0.45\linewidth}`,
    body: String.raw`\centering
$1
\caption{$2}
\label{fig:$3}`,
  },
  {
    name: "subtable",
    from: "subcaption",
    about: "Part of a table",
    args: String.raw`{0.45\linewidth}`,
    body: String.raw`\centering
\caption{$1}
$0`,
  },
  ...lines(
    "tabularx",
    String.raw`tabularx{\linewidth}{$1} Table of a given width, with X columns`
  ),
  ...lines("longtable", `longtable{$1} Table over several pages`),
  ...lines("threeparttable", `threeparttable Table with notes below`),
  ...lines("listings", `lstlisting[language=$1] Program code`),
  ...lines("minted", `minted{$1} Program code with colours`),
  ...lines(
    "tikz",
    `
tikzpicture Drawing
scope Part of a drawing with own options`
  ),
  {
    name: "axis",
    from: "pgfplots",
    about: "Plot, within a tikzpicture",
    args: "[xlabel={$1}, ylabel={$2}]",
    body: String.raw`\addplot $0;`,
  },
  {
    name: "frame",
    from: "beamer",
    about: "Slide",
    args: "{$1}",
  },
  ...lines(
    "beamer",
    `
block{$1} Box with a title
alertblock{$1} Box with a warning
exampleblock{$1} Box with an example
columns Columns side by side
column{0.5\\textwidth} One of several columns`
  ),
  {
    name: "algorithm",
    from: "algorithm",
    about: "Algorithm with a caption, placed where it fits",
    args: "[htbp]",
    body: String.raw`\caption{$1}
\label{alg:$2}
$0`,
  },
  {
    name: "algorithmic",
    from: "algpseudocode",
    about: "Steps of an algorithm, with line numbers",
    args: "[1]",
    body: String.raw`\State $0`,
  },
  ...lines("multicol", `multicols{2} Text in several columns`),
  ...lines("wrapfig", `wrapfigure{r}{$1} Figure with text around it`),
  ...lines(
    "rotating",
    `sidewaysfigure Figure turned by 90 degrees
sidewaystable Table turned by 90 degrees`
  ),
  ...lines("pdflscape", `landscape Pages turned by 90 degrees`),
  ...lines("tcolorbox", `tcolorbox Coloured box`),
  ...lines("csquotes", `displayquote Longer quotation`),
  ...lines("comment", `comment Text that is left out`),
  ...lines("setspace", `spacing{$1} Text with another line distance`),
]

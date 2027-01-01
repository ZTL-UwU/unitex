// Edits small documents again and again, and compares what the viewer has with
// clean runs: right after each early stop, and when the document is settled.
//
//   node prove-generated.ts ENGINE TEXLIVE [family...]
//
// ENGINE has the format, and TEXLIVE the bundle as the server has it. With
// UNITEX_CHECKPOINT_MB, checkpoints have only so much memory, and no file.
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { Pages } from "../src/pages.ts"
import { type Clean, differences } from "./driver-oracle.ts"
import { Bench, type Content, loadTools } from "./node-session.ts"
import { type Colour, jpeg, pdf, png } from "./pictures.ts"

const tex = String.raw
type Files = Record<string, Content>
interface Parts {
  preamble?: string
  /** What the pages have besides their number, from the first on. */
  pages: Record<number, string>
  files?: Files
}

const colour = (n: number): Colour => [n * 20, 80, 200 - n * 10]
const circle = (n: number) =>
  tex`\begin{tikzpicture}\draw[fill=blue!${10 + n}] (0,0) circle (1.${n});\end{tikzpicture}`
const graphicx = tex`\usepackage{graphicx}`

/** A document for each number from 0 to 10. */
const families: Record<string, (n: number) => Parts> = {
  fonts: (n) => ({
    pages: {
      1: [tex`\textbf{bold}`, tex`$\alpha_${n}$`, tex`\texttt{mono}`][n % 3]!,
      2:
        n % 2
          ? tex`\textit{italic} $x^{${n}}$`
          : tex`$x^{${n}}$ \textit{italic}`,
      7: [tex`\textsf{sans}`, "", tex`{\Large\textsc{caps}}`, "text"][n % 4]!,
    },
  }),
  counters: (n) => ({
    preamble: tex`\newcounter{alphaX}`,
    pages: { 5: tex`${n} \setcounter{alphaX}{${n}}`, 7: tex`\arabic{alphaX}` },
  }),
  definitions: (n) => ({
    pages: {
      1: tex`\def\newtext{}`,
      5: tex`\def\newtext{Value ${n}}`,
      7: tex`\newtext`,
    },
  }),
  floats: (n) => ({
    pages: {
      5: tex`\begin{figure}[t]Float ${n}\end{figure} Footnote\footnote{Number ${n}}`,
    },
  }),
  marks: (n) => ({
    preamble: tex`\pagestyle{myheadings}`,
    pages: { 5: tex`${n} \markboth{Left ${n}}{Right ${n}}` },
  }),
  included: (n) => ({
    pages: { 5: tex`\include{part}` },
    files: { "part.tex": `File ${n}` },
  }),
  links: (n) => ({
    preamble: tex`\usepackage{hyperref}`,
    pages: {
      5: tex`\href{https://example.org/${n}}{Here}\label{p${n}}`,
      7: tex`\href{https://example.org/final}{End}`,
    },
  }),
  writes: (n) => ({
    preamble: tex`\newwrite\sample\immediate\openout\sample=generated.txt`,
    pages: { 5: tex`\write\sample{Value ${n}}`, 7: tex`\write\sample{End}` },
  }),
  length: (n) => ({
    pages: {
      5: "Some text.\n\n".repeat(n) + "An extra page.\\newpage\n".repeat(n % 3),
      7: tex`\setcounter{page}{40}`,
    },
  }),
  errors: (n) => ({
    pages: { 5: ["\\be", "\\unknowncommand", "Fixed"][n % 3]! + ` ${n}` },
  }),
  lua: (n) => ({
    preamble: tex`\usepackage{pdftexcmds}`,
    pages: {
      5:
        n % 2
          ? tex`\directlua{x=${n}}`
          : tex`${n} \directlua{oberdiek.pdftexcmds.strcmp("a","b")}`,
    },
  }),
  // The picture itself, and text beside pictures.
  drawings: (n) => ({
    preamble: tex`\usepackage{tikz}\usetikzlibrary{shadows,fadings}`,
    pages: {
      2: circle(4),
      4: tex`${n} ${circle(3)}`,
      5: circle(n),
      6: tex`\tikz\draw[opacity=.5,thick,dashed] (0,0) -- (${n % 3},1);`,
      8: tex`\tikz\node[drop shadow,fill=white,draw]{Shadow};`,
    },
  }),
  // The file, its size and type, and how it is shown.
  images: (n) => ({
    preamble: graphicx,
    pages: {
      2: tex`\includegraphics{a.png}`,
      5: tex`${n % 4} \includegraphics[width=${20 + (n % 3)}mm,angle=${n % 2}]{b.png}`,
      7: tex`\includegraphics{b.png}\includegraphics[page=${1 + (n % 2)}]{two.pdf}`,
      9: tex`\includegraphics{same.png}`,
    },
    files: {
      "a.png": png(colour(n >> 2)),
      "b.png": n % 5 === 4 ? jpeg : png(colour(n), [40 + (n % 2) * 20, 30]),
      "two.pdf": pdf([colour(n >> 1), colour(3)]),
      "same.png": png(colour(3)),
    },
  }),
  // A picture on another page, and one more or less.
  moves: (n) => ({
    preamble: tex`\usepackage{tikz}`,
    pages: {
      [3 + (n % 4)]: circle(2),
      [4 + (n % 3)]: tex`${n} \includegraphics{a.png}`,
      8: n % 2 ? tex`\includegraphics{a.png}` : "",
      9: tex`\includegraphics{b.png}${circle(5)}`,
    },
    files: { "a.png": png(colour(1)), "b.png": png(colour(2)) },
  }),
  // Boxes that are saved once and used later, also with an image in them.
  boxes: (n) => ({
    preamble: tex`${graphicx}\newsavebox{\mine}\sbox{\mine}{Saved \includegraphics{a.png}}`,
    pages: {
      1: tex`\setbox1\hbox{First}\immediate\saveboxresource1\xdef\first{\the\lastsavedboxresourceindex}`,
      3: tex`\useboxresource\first`,
      5: tex`${n} \setbox1\hbox{Box ${n >> 1}\includegraphics{a.png}}\immediate\saveboxresource1\xdef\second{\the\lastsavedboxresourceindex}`,
      6: tex`\useboxresource\second`,
      7: tex`\usebox{\mine}\useboxresource\first`,
      9: tex`\useboxresource\second`,
    },
    files: { "a.png": png(colour(1)) },
  }),
}
function documentOf({ preamble = "", pages, files = {} }: Parts): Files {
  const body = Array.from(
    { length: 10 },
    (_, i) => `Page ${i + 1} of them. ${pages[i + 1] ?? ""}`
  ).join("\\newpage\n")
  const main = `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`
  return { "main.tex": main, ...files }
}

const [engineDir, texliveDir, ...chosen] = process.argv.slice(2)
if (!engineDir || !texliveDir) {
  console.log("SKIP prove-generated: supply the engine and TeX Live")
  process.exit(0)
}
const megabytes = Number(process.env.UNITEX_CHECKPOINT_MB)
const space = megabytes ? { room: 0, memory: megabytes * 2 ** 20 } : {}
const tools = loadTools(
  texliveDir,
  readFileSync(join(texliveDir, "version"), "utf8").trim(),
  join(engineDir, "lualatex.fmt")
)

let hasStopped = false
let isWrong = false
const { keep } = Pages.prototype
Pages.prototype.keep = function (suffix) {
  keep.call(this, suffix)
  hasStopped = true
}

for (const name of chosen.length > 0 ? chosen : Object.keys(families)) {
  const family = families[name]!
  const content = (n: number) => documentOf(family(n))
  const bench = new Bench(
    tools,
    new Map(Object.entries(content(0))),
    "main.tex",
    space
  )
  await bench.compile()
  const cleans = new Map<number, Clean>()
  const found: string[] = []
  let [stops, fromPdf, looked] = [0, 0, 0]
  for (let i = 0; i < 100; i++) {
    const [step, k] = [1 + Math.floor(i / 10), 1 + (i % 10)]
    const n = ((step === 6 && k <= 2 ? 3 - k : k) * step) % 11
    bench.change(content(n))
    if (!cleans.has(n)) cleans.set(n, await bench.clean())
    const clean = cleans.get(n)!
    const compare = () =>
      differences(bench.viewer, clean, { hasErrors: clean.errors.length > 0 })
    const { stats } = bench.session
    const { checked } = stats
    let early: string[] | null = null
    hasStopped = false
    // The last look before the run goes on with the pages after the stop.
    bench.onTurn = () => {
      if (hasStopped && stats.checked === checked) early = compare()
    }
    await bench.compile()
    bench.onTurn = () => {}
    if (hasStopped) stops++
    if (early) looked++
    for (const [when, list] of [
      ["early", early ?? []],
      ["settled", compare()],
    ] as const)
      for (const text of list) found.push(`${when} ${i} (${n}): ${text}`)
    if (JSON.stringify(bench.viewer.errors) !== JSON.stringify(clean.errors))
      found.push(`errors ${i} (${n})`)
    for (const page of bench.viewer.pages.values()) if (page.pdf) fromPdf++
  }
  const { checked, differences: wrong, refused } = bench.session.stats
  if (wrong > 0) found.push(`${wrong} pages differ on idle`)
  if (found.length > 0) isWrong = true
  console.log(
    `${name}: ${stops} stops, ${looked} looked at, ${checked} pages checked, ${fromPdf} from the PDF,`,
    refused ? `refused ${refused.kind},` : "",
    found.length > 0 ? found.slice(0, 10) : "no differences"
  )
  bench.close()
}
// The engine leaves the status of the last document there.
process.exitCode = isWrong ? 1 : 0

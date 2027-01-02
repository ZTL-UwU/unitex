// Writes which objects of a bundle a document needs, so that the driver can load
// them before the engine asks. It runs a small document for each name below with
// the real engine, and keeps what that reads and a document without it does not.
// Both drivers for LuaLaTeX get a table. The format in the bundle is only for
// realtime-tex.
// Usage: node tooling/texlive/ahead.mjs BUNDLE_FOLDER ENGINE_FOLDER
import { readFileSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads"
import { gunzipSync } from "node:zlib"
import { texliveVersion } from "../../packages/compiler-rtex/src/pinned.ts"
import { engine, sha } from "./engine.mjs"
import { bundle, lookup } from "./lookup.mjs"

const outputOf = (name) =>
  resolve(import.meta.dirname, `../../packages/${name}/src/ahead.json`)
const words = (text) => text.trim().split(/\s+/)

const classes = words(`
  acmart amsart amsbook amsproc apa7 beamer book ctexart ctexbeamer ctexbook
  ctexrep elsarticle exam extarticle extreport IEEEtran jlreq letter llncs
  ltxdoc memoir minimal moderncv report revtex4-2 scrartcl scrbook scrlttr2
  scrreprt slides standalone tufte-book tufte-handout`)
const packages = words(`
  a4wide abstract accents acro acronym adjustbox algorithm algorithm2e
  algorithmic algorithmicx algpseudocode amsbsy amscd amsfonts amsmath amsopn
  amssymb amstext amsthm animate appendix array authblk avant babel balance bbm
  bbold beramono biblatex bigstrut bm bookman bookmark booktabs boxedminipage
  braket breakcites breqn calc cancel caption ccfonts changepage charter
  chemfig chngcntr circuitikz cite cleveref CJKutf8 cmbright color colortbl
  comment courier csquotes csvsimple ctex currfile datetime datetime2 dcolumn
  diagbox dirtree dsfont ebgaramond emptypage enumerate enumitem environ eqparbox
  esint esvect etoolbox eucal eufrak eulervm eurosym euscript everypage extarrows
  extramarks fancybox fancyhdr fancyvrb filecontents float flushend fontawesome
  fontawesome5 fontenc fontspec footmisc footnote forest forloop framed fullpage
  fvextra gensymb geometry glossaries graphics graphicx helvet hhline hyperref
  hyphenat ifthen ifpdf iftex imakeidx import indentfirst inputenc kantlipsum
  kotex kpfonts lastpage latexsym lettrine libertine libertinus lineno lipsum
  listings listofitems lmodern longtable lscape ltablex luacode luatexja makecell
  makeidx marginnote marvosym mathabx mathpartir mathpazo mathptmx mathrsfs
  mathtools mdframed mhchem microtype minted multicol multirow musicography
  nameref natbib needspace newfloat newtxmath newtxtext newunicodechar
  nicefrac nicematrix nomencl ntheorem optidef outlines pagecolor palatino
  paracol parskip pdflscape pdfpages pgf pgffor pgfplots pgfplotstable physics
  physics2 pifont placeins polyglossia preview proof pstricks qtree quantikz
  ragged2e refcount relsize rotating sansmath savesym sectsty setspace
  siunitx soul soulutf8 sourcecodepro stackengine standalone stfloats stmaryrd
  subcaption subfig subfigure subfiles svg tabu tabularray tabularx tabulary
  tcolorbox tensor textcomp textgreek textpos tgheros tgpagella tgtermes
  thm-restate thmtools threeparttable threeparttablex tikz tikz-3dplot tikz-cd
  tikz-feynman tikz-qtree times titlesec titletoc titling tkz-euclide tocbibind
  tocloft todonotes totcount totpages transparent truncate turnstile txfonts type1cm
  ulem underscore unicode-math units upgreek upquote url varioref verbatim wasysym
  wrapfig xargs xcolor xcolor-solarized xfrac xkeyval xparse xspace xstring xurl
  xy zref`)
const languages = words(`
  brazilian czech danish dutch english finnish french german greek
  italian ngerman norsk polish portuguese russian spanish swedish turkish
  ukrainian`)
const libraries = words(`
  3d angles arrows arrows.meta automata backgrounds bending calc chains
  circuits.ee.IEC circuits.logic.US cd decorations decorations.markings
  decorations.pathmorphing decorations.pathreplacing decorations.text er
  external fadings fit graphs intersections matrix mindmap patterns
  patterns.meta perspective petri plotmarks positioning quotes scopes shadings
  shadows shapes shapes.arrows shapes.callouts shapes.geometric shapes.misc
  shapes.multipart shapes.symbols snakes spy svg.path through topaths tikzmark
  trees`)
const themes = words(`
  AnnArbor Antibes Bergen Berkeley Berlin Boadilla boxes CambridgeUS Copenhagen
  Darmstadt default Dresden Frankfurt Goettingen Hannover Ilmenau JuanLesPins
  Luebeck Madrid Malmoe Marburg metropolis Montpellier PaloAlto Pittsburgh
  Rochester Singapore Szeged Warsaw`)
const fonts = words(`
  default professionalfonts serif structurebold structureitalicserif
  structuresmallcapsserif`)

/** The usual fonts of a text, which most packages only change. */
const text = String.raw`\section{A}Text \textbf{bold} \emph{italic}
  $x_i+\alpha^2=\sum y$`
const frame = String.raw`\begin{frame}{Title}\begin{itemize}\item One
  \end{itemize}$x_i+\alpha^2=\sum y$\end{frame}`

const document = (type, preamble = "", body = text) =>
  String.raw`\documentclass${type}${preamble}\begin{document}${body}\end{document}`
const plain = document("{article}")
const slides = document("{beamer}", "", frame)
const drawing = document("{article}", String.raw`\usepackage{tikz}`)

/** For each name: documents with it, each with the one to compare it with. */
const probes = new Map()
const probe = (name, source, without = plain) =>
  probes.set(name, [...(probes.get(name) ?? []), [source, without]])

// What the driver finds in the text itself. The rest are names of files.
const empty = document("{article}", "", "Text")
for (const [name, body] of [
  [String.raw`\maketitle`, String.raw`\title{A}\author{B}\maketitle`],
  [String.raw`\section`, String.raw`\section{A}`],
  [String.raw`\chapter`, String.raw`{\Huge\bfseries A}`],
  [String.raw`\tableofcontents`, String.raw`\textbf{A}`],
  [String.raw`\textbf`, String.raw`\textbf{A}`],
  [String.raw`\emph`, String.raw`\emph{A}`],
  [String.raw`\textit`, String.raw`\textit{A}`],
  [String.raw`\texttt`, String.raw`\texttt{A}`],
  [String.raw`\footnote`, String.raw`\footnote{A}`],
  ["{abstract}", String.raw`\begin{abstract}A\end{abstract}`],
  ["{verbatim}", String.raw`\texttt{A}`],
  ...["$", String.raw`\(`, String.raw`\[`, "{equation", "{align"].map(
    (name) => [name, String.raw`$x_i+\alpha^2=\sum y$`]
  ),
]) {
  probe(name, document("{article}", "", "Text " + body), empty)
}
/** Also with a single line. The longer one hides what a heading needs as well. */
function probeBoth(name, type, preamble, body, line = "Text") {
  probe(name, document(type, preamble, body))
  probe(name, document(type, preamble, line), empty)
}
// The regular face that Chinese text has. Headings also need the bold one.
const chinese = "中文"
for (const size of [11, 12])
  probeBoth(`size${size}.clo`, `[${size}pt]{article}`, "", text)
for (const name of classes) {
  const line = name.startsWith("ctex") ? chinese : "Text"
  if (/beamer/.test(name))
    probe(`${name}.cls`, document(`{${name}}`, "", frame.replace("One", line)))
  else
    probeBoth(
      `${name}.cls`,
      `{${name}}`,
      "",
      line + " $x_i+\\alpha^2=\\sum y$",
      line
    )
}
const before = {
  babel: "[english]{babel}",
  biblatex: "[backend=bibtex]{biblatex}",
  fontenc: "[T1]{fontenc}",
  inputenc: "[utf8]{inputenc}",
}
for (const name of packages) {
  const line = name === "ctex" ? chinese : "Text"
  const preamble = `\\usepackage${before[name] ?? `{${name}}`}`
  probeBoth(`${name}.sty`, "{article}", preamble, line + text, line)
}
for (const name of languages)
  probe(
    `${name}.ldf`,
    document("{article}", `\\usepackage[${name}]{babel}`),
    document("{article}", `\\usepackage${before.babel}`)
  )
for (const name of libraries)
  probe(
    `tikzlibrary${name}.code.tex`,
    document("{article}", `\\usepackage{tikz}\\usetikzlibrary{${name}}`),
    drawing
  )
for (const [command, names] of [
  ["theme", themes],
  ["fonttheme", fonts],
])
  for (const name of names)
    probe(
      `beamer${command}${name}.sty`,
      document("{beamer}", `\\use${command}{${name}}`, frame),
      slides
    )

/** Runs documents, and gives the objects that each has read, in order. */
async function reader({ folder, engineFolder }) {
  const host = await engine(engineFolder)
  const get = (hash) => readFileSync(join(folder, hash))
  const { sizes, read } = bundle(
    texliveVersion,
    host.hash,
    get,
    sha,
    gunzipSync
  )
  const { index } = JSON.parse(get(texliveVersion))
  const entries = lookup(JSON.parse(gunzipSync(get(index))))
  return (source) => {
    const paths = new Set()
    let problem = null
    try {
      host.run(
        sizes,
        read,
        [["main.tex", source]],
        ["-fmt=lualatex", "main.tex"],
        (path) => paths.add(path)
      )
    } catch (error) {
      problem = /^! .*/m.exec(error.message)?.[0] ?? error.message
    }
    const hashes = new Set([...paths].map((path) => entries.get(path).hash))
    const format = entries.get("/texmf-dist/web2c/lualatex.fmt").hash
    return { hashes: [...hashes], format, problem }
  }
}

if (isMainThread) {
  const [folder, engineFolder] = process.argv.slice(2).map((p) => resolve(p))
  // Every document needs these. realtime-tex loads luatexbase.
  const starts = {
    "compiler-rtex": document("{article}", "\\usepackage{luatexbase}", "Text"),
    "compiler-tex": empty,
  }
  const sources = [
    ...new Set([...Object.values(starts), ...[...probes.values()].flat(2)]),
  ]
  const results = new Map()
  let next = 0
  // Each needs some hundred MB.
  const count = Math.min(6, Math.ceil(availableParallelism() / 3))
  await Promise.all(
    Array.from({ length: count }, () => {
      const worker = new Worker(import.meta.filename, {
        workerData: { folder, engineFolder },
      })
      return new Promise((resolve, reject) => {
        worker.on("error", reject)
        worker.on("message", (result) => {
          if (result) results.set(result.source, result)
          const source = sources[next++]
          if (source !== undefined) return worker.postMessage(source)
          void worker.terminate()
          resolve()
        })
      })
    })
  )

  for (const [name, pairs] of probes) {
    const problem = pairs
      .map(([source]) => results.get(source).problem)
      .find(Boolean)
    if (!problem) continue
    console.warn("Left out:", name, problem)
    probes.delete(name)
  }
  for (const [driver, start] of Object.entries(starts))
    writeTable(driver, start)

  function writeTable(driver, start) {
    const { index } = JSON.parse(readFileSync(join(folder, texliveVersion)))
    const { hashes, format, problem } = results.get(start)
    if (problem) throw new Error(problem)
    const always = [...new Set([texliveVersion, index, ...hashes])].filter(
      (hash) => hash !== format || driver === "compiler-rtex"
    )
    const objects = [...always]
    const numbers = new Map(objects.map((hash, i) => [hash, i]))
    const names = {}
    for (const [name, pairs] of probes) {
      const known = new Set([...always, format])
      const found = pairs.flatMap(([source, without]) => {
        const others = new Set(results.get(without).hashes)
        return results.get(source).hashes.filter((hash) => !others.has(hash))
      })
      const more = [...new Set(found)].filter((hash) => !known.has(hash))
      if (more.length === 0) continue
      names[name] = more
        .map((hash) => {
          if (!numbers.has(hash)) numbers.set(hash, objects.push(hash) - 1)
          return numbers.get(hash)
        })
        .join(" ")
    }
    const table = { texliveVersion, always: always.length, names, objects }
    writeFileSync(outputOf(driver), JSON.stringify(table, null, 2) + "\n")
    const sizeOf = (hash) => readFileSync(join(folder, hash)).length
    console.log(driver, {
      names: Object.keys(names).length,
      objects: objects.length,
      alwaysBytes: always.reduce((sum, hash) => sum + sizeOf(hash), 0),
    })
  }
} else {
  const run = await reader(workerData)
  parentPort.on("message", (source) =>
    parentPort.postMessage({ source, ...run(source) })
  )
  parentPort.postMessage(null)
}

// Use the full TeX Live bundle. These font families do not ship in the
// small test bundle, and local font caches can mask a first load.
import { strict as assert } from "node:assert"
import { differences } from "./driver-oracle.ts"
import { Bench, type Tools } from "./node-session.ts"

const mainFont = (family: string) =>
  String.raw`\usepackage{fontspec}\setmainfont{${family}}`
const termes = mainFont("TeX Gyre Termes")

const cases: Record<string, [preamble: string, first?: string, last?: string]> =
  {
    termes: [termes],
    libertinus: [mainFont("Libertinus Serif")],
    fira: [mainFont("Fira Sans")],
    source: [mainFont("Source Serif Pro")],
    feature: [termes, "\\addfontfeature{LetterSpace=2}"],
    late: [
      termes,
      "",
      String.raw`\font\later="name:Fira Sans:mode=node;" at 10pt \later{}Later`,
    ],
    biblatex: [
      "\\usepackage[backend=biber]{biblatex}\\addbibresource{x.bib}",
      "\\cite{x}",
    ],
    listings: ["\\usepackage{listings}", "\\lstinline|abc|"],
    cleveref: ["\\usepackage{cleveref}"],
    siunitx: ["\\usepackage{siunitx}", "\\qty{23}{m}"],
    tcolorbox: [
      "\\usepackage{tcolorbox}",
      "\\begin{tcolorbox}Box\\end{tcolorbox}",
    ],
    plain: ["\\setbeamertemplate{navigation symbols}{}"],
    beamer: [""],
    madrid: ["\\usetheme{Madrid}"],

    math: [
      "\\usepackage{unicode-math}\\setmathfont{latinmodern-math.otf}",
      "$x=1$",
    ],
    microtype: ["\\usepackage{microtype}"],
    tracking: [
      "\\usepackage[tracking=true]{microtype}",
      "\\textls{Test}\\microtypesetup{protrusion=false}",
    ],
    languages: [
      "\\usepackage[english,ngerman]{babel}\\usepackage{microtype,csquotes,hyperref,cleveref}",
      '\\enquote{Gr"uße} \\foreignlanguage{english}{Sample}',
      "\\selectlanguage{english}Result",
    ],
    versions: [
      "\\usepackage{unicode-math}\\setmathfont{Latin Modern Math}\\setmathfont[version=bold]{Libertinus Math}",
      "\\mathversion{bold}$x^2$",
    ],
    punctuation: [
      "\\usepackage{polyglossia}\\setdefaultlanguage{french}",
      "Bonjour !",
      "Comment ça va ?",
    ],
    polyglossia: ["\\usepackage{polyglossia}\\setdefaultlanguage{german}"],
    french: ["\\usepackage[french]{babel}", "« Oui ! »", "Pourquoi : oui ?"],
    czech: [
      "\\usepackage{polyglossia}\\setdefaultlanguage{czech}",
      "Př. 5 km v lese a ve městě.",
      "Ch. Novák",
    ],
    locales: [
      "\\usepackage[english,italian,spanish,ngerman]{babel}\\babelprovide[import]{dutch}",
      "\\foreignlanguage{dutch}{Een woord}",
    ],
    ngerman: ["\\usepackage[ngerman]{babel}"],
  }
const refused: typeof cases = {
  minted: ["\\usepackage{minted}"],
  luacode: ["\\usepackage{luacode}", "\\directlua{example=42}"],
}

export async function proveLua(tools: Tools, names: string[]) {
  for (const [name, [preamble, first = "", last = ""]] of Object.entries({
    ...cases,
    ...refused,
  })) {
    if (names.length && !names.includes(name)) continue
    const slides = ["beamer", "madrid", "plain"].includes(name)
    const body = [`Page 1. ${first}`, "Page 2.", `Page 3. ${last}.`]
      .map((text) => (slides ? `\\begin{frame}${text}\\end{frame}` : text))
      .join(slides ? "\n" : "\\newpage\n")
    const main = String.raw`\documentclass{${slides ? "beamer" : "article"}}
${preamble}
\begin{document}
${body}
\end{document}
`
    const files = new Map([["main.tex", main]])
    if (name === "biblatex")
      files.set("x.bib", "@book{x,title={Test},author={One},year={2026}}")
    const bench = new Bench(tools, files, "main.tex")
    try {
      await bench.compile()
      const edited =
        name === "french"
          ? main.replace("Oui", "Non")
          : main.replace("Page 1.", "Edited.")
      bench.change({ "main.tex": edited })
      await bench.compile()
      const stats = bench.session.stats
      console.log(name, stats.last ?? stats.refused ?? stats.blocker)
      assert.equal(stats.differences, 0, name)
      if (Object.hasOwn(cases, name)) {
        assert.ok(stats.last, name)
        assert.deepEqual(
          differences(bench.viewer, await bench.clean()),
          [],
          name
        )
        if (name === "french") {
          for (const change of [
            edited.replace("Page 1.", "Page 1.\\NoAutoSpacing"),
            edited.replace(
              "{babel}",
              "{babel}\\frenchsetup{ThinColonSpace=true}"
            ),
            edited.replace("{babel}", "{babel}\\FBsetspaces{colon}{.3}{0}{0}"),
          ]) {
            for (const text of [change, edited]) {
              const before = stats.stops
              bench.change({ "main.tex": text })
              await bench.compile()
              assert.equal(stats.stops, before, change)
              assert.equal(stats.differences, 0)
              assert.deepEqual(
                differences(bench.viewer, await bench.clean()),
                []
              )
            }
          }
        }
        if (name === "late" || name === "feature") {
          const changed =
            name === "late"
              ? edited.replace("Fira Sans", "Source Serif Pro")
              : edited.replace("LetterSpace=2", "LetterSpace=3")
          bench.change({ "main.tex": changed })
          await bench.compile()
          assert.equal(stats.differences, 0, name)
          assert.deepEqual(
            differences(bench.viewer, await bench.clean()),
            [],
            name
          )
        }
      } else {
        assert.equal(stats.stops, 0, name)
        assert.ok(stats.refused, name)
      }
    } finally {
      bench.close()
    }
  }
}

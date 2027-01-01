// Run with the full bundle. The package fonts are absent from the unit fixtures.
import { strict as assert } from "node:assert"
import { differences } from "./driver-oracle.ts"
import { Bench, type Tools } from "./node-session.ts"

export async function proveCjk(tools: Tools, names: string[]) {
  for (const cls of ["ctexart", "ltjsarticle"]) {
    if (!names.length || names.includes(cls + "-structure"))
      await proveStructure(tools, cls)
    for (const kind of ["paper", "listings"]) {
      if (!names.length || names.includes(cls + "-" + kind))
        await provePaper(tools, cls, kind === "listings")
    }
  }
  for (const name of [
    "ctexart",
    "ltjsarticle",
    "ltjtarticle",
    "ruby",
    "tate",
    "dtou",
  ]) {
    if (names.length && !names.includes(name)) continue
    const ruby = name === "ruby"
    const box = name === "tate" || name === "dtou"
    const excluded = ruby || box || name === "ltjtarticle"
    const example = ruby
      ? "\\ruby{日本}{にほん}"
      : box
        ? `\\hbox{\\${name} 日本語}`
        : "日本語"
    const doc = (
      word: string,
      skip: number,
      header = ""
    ) => String.raw`${header}
\documentclass{${ruby || box ? "ltjarticle" : name}}
${ruby ? "\\usepackage{luatexja-ruby}" : ""}
\begin{document}
\ltjglobalsetparameter{kanjiskip=${skip}pt}
${word}中文
日本語。
\newpage
Middle.
\newpage
${example}。\ltjgetparameter{kanjiskip}
\newpage
End.
\end{document}
`
    const b = new Bench(
      tools,
      new Map([["main.tex", doc("ABC", 1)]]),
      "main.tex"
    )
    try {
      await b.compile()
      const stats = b.session.stats
      const check = async (text: string, stop: boolean) => {
        const before = stats.stops
        b.change({ "main.tex": text })
        await b.compile()
        assert.equal(stats.stops > before, stop, name)
        assert.equal(stats.differences, 0, name)
        assert.deepEqual(differences(b.viewer, await b.clean()), [], name)
      }
      await check(doc("XYZ", 1), !excluded)
      if (!excluded) {
        await check(doc("XYZ", 3), false)
        // Return to the checkpoint before the kernel and the package loads.
        await check(doc("XYZ", 3, "% preamble"), true)
        await check(doc("ABC", 3, "% preamble"), true)
      }
      console.log(name, stats)
    } finally {
      b.close()
    }
  }
}

function paper(cls: string, value: string) {
  return String.raw`\documentclass{${cls}}
\usepackage{amsmath,amsthm,amssymb,bm,booktabs,tikz,hyperref}
\newtheorem{thm}{定理}
\begin{document}
\begin{abstract}平均値\end{abstract}
\tableofcontents
\clearpage
\section{実験}\label{test}
\begin{enumerate}
\item 測定 ${value}\footnote{記録}
\item 比較
\end{enumerate}
\begin{thm}$x>0$\end{thm}
\begin{align*}y&=x+1\\z&=y^2\end{align*}
\begin{table}[h]\centering\caption{平均値}
\begin{tabular}{lr}\toprule $n$&$y$\\\midrule 10&1\\\bottomrule\end{tabular}
\end{table}
\begin{center}\begin{tikzpicture}\node[draw]{結果};\end{tikzpicture}\end{center}
\clearpage
\ref{test} \cite{a}
\newpage
\begin{thebibliography}{9}\bibitem{a}資料\end{thebibliography}
\end{document}
`
}

function listing(cls: string, value: string) {
  // The environment calls insert again. Its exit should remove the callback once.
  return String.raw`\documentclass{${cls}}
\usepackage{listings}
\begin{document}
\directlua{luatexja.listings.insert_cb()}
\begin{lstlisting}[language=C]
int x = ${value}; // 文字
${"x++; // 日本語\n".repeat(140)}
\end{lstlisting}
\clearpage
文字。
\end{document}
`
}

async function provePaper(tools: Tools, cls: string, listings: boolean) {
  const doc = listings ? listing : paper
  const b = new Bench(tools, new Map([["main.tex", doc(cls, "1")]]), "main.tex")
  try {
    await b.compile()
    const stats = b.session.stats
    const before = stats.stops
    b.change({ "main.tex": doc(cls, "2") })
    await b.compile()
    assert.deepEqual(b.viewer.errors, [])
    assert.ok(stats.stops > before, JSON.stringify(stats))
    if (listings) assert.equal(stats.last?.after, 1)
    assert.equal(stats.differences, 0)
    assert.deepEqual(differences(b.viewer, await b.clean()), [])
    console.log(cls, listings ? "listings" : "paper", stats.last)
  } finally {
    b.close()
  }
}

// Use the fonts on the first page so that adding a group on the second
// exercises its effects independently of first-time font loading.
async function proveStructure(tools: Tools, cls: string) {
  const list = String.raw`\begin{itemize}\item 文字\end{itemize}`
  const large = String.raw`{\large 文字}`
  const doc = (extra: string) => String.raw`\documentclass{${cls}}
\begin{document}
文字 ${large} ${list}
\newpage
本文
${extra}
\newpage
日本語。\ltjgetparameter{kanjiskip}
\newpage
文字。
\end{document}
`
  const b = new Bench(tools, new Map([["main.tex", doc("")]]), "main.tex")
  try {
    await b.compile()
    const stats = b.session.stats
    const check = async (extra: string, stop: boolean) => {
      const before = stats.stops
      b.change({ "main.tex": doc(extra) })
      await b.compile()
      assert.deepEqual(b.viewer.errors, [])
      assert.equal(stats.stops > before, stop, cls + " " + extra)
      assert.equal(stats.differences, 0)
      assert.deepEqual(differences(b.viewer, await b.clean()), [])
    }
    for (const extra of [large, list]) {
      await check(extra, true)
      await check("", true)
    }
    await check(String.raw`\ltjglobalsetparameter{kanjiskip=5pt}`, false)
    await check("", false)
    await check(String.raw`\ltjdefcharrange{8}{26085-26086}`, false)
    console.log(cls, "structure", stats.stops, stats.checked)
  } finally {
    b.close()
  }
}

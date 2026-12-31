// Run with the full bundle. The package fonts are absent from the unit fixtures.
import { strict as assert } from "node:assert"
import { differences } from "./driver-oracle.ts"
import { Bench, type Tools } from "./node-session.ts"

export async function proveCjk(tools: Tools, names: string[]) {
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

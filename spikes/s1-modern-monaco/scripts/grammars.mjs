// Works out which grammar files a language needs. C5 can start from this.
import { readFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { grammars } from "tm-grammars"

const dir = join(dirname(fileURLToPath(import.meta.resolve("tm-grammars"))), "grammars")
export const file = (name) => join(dir, `${name}.json`)
const byName = new Map(grammars.map((g) => [g.name, g]))
const byScope = new Map(grammars.map((g) => [g.scopeName, g.name]))

/** Languages that this grammar includes directly, read from the file. */
export function includes(name) {
  const out = new Set()
  const unknown = new Set()
  JSON.parse(readFileSync(file(name), "utf8"), (key, value) => {
    if (key === "include" && typeof value === "string" && !/^[#$]/.test(value)) {
      const scope = value.split("#")[0]
      const target = byScope.get(scope)
      if (target === undefined) unknown.add(scope)
      else if (target !== name) out.add(target)
    }
    return value
  })
  return { names: [...out].sort(), unknown: [...unknown].sort() }
}
/** The grammar, what it embeds, and what those embed, `depth` levels down. */
export function closure(name, depth = Infinity) {
  const seen = new Set([name])
  let edge = [name]
  for (let i = 0; i < depth && edge.length; i++)
    edge = [...new Set(edge.flatMap((n) => includes(n).names))].filter((n) => !seen.has(n) && seen.add(n))
  return [...seen]
}
export const embedded = (name) => byName.get(name)?.embedded ?? []

// Languages people put in documents. LaTeX names 17 itself. Typst names 50-odd,
// so it gets LaTeX's list plus a few.
// gnuplot is left out because its grammar is GPL 3.0. Without it, gnuplot blocks
// are plain text and the rest of LaTeX is unaffected.
const latex = closure("latex", 1).filter((n) => n !== "gnuplot")
export const sets = {
  latex,
  tex: ["tex", "r"],
  bibtex: ["bibtex"],
  typst: ["typst", ...latex.filter((n) => includes("typst").names.includes(n)), "c", "cpp", "go", "json", "r", "sql", "bibtex"],
}

if (process.argv[1] === import.meta.filename) {
  const size = (names) => {
    const files = names.map((n) => JSON.stringify(JSON.parse(readFileSync(file(n), "utf8"))))
    return `${names.length} files, ${(files.join("").length / 1e3).toFixed(0)} kB, ${(files.reduce((a, f) => a + gzipSync(f).length, 0) / 1e3).toFixed(0)} kB gzip`
  }
  for (const name of Object.keys(sets)) {
    const direct = includes(name)
    console.log(`\n${name}: package lists ${embedded(name).length}, file includes ${direct.names.length}, same: ${[...embedded(name)].sort().join() === direct.names.join()}`)
    console.log("  direct:", closure(name, 1).join(" "), "|", size(closure(name, 1)))
    console.log("  every level:", size(closure(name)))
    console.log("  scopes with no grammar in the package:", direct.unknown.join(" ") || "none")
    console.log("  used here:", sets[name].join(" "), "|", size(sets[name]))
  }
  console.log("\nlicences:", Object.values(sets).flat().filter((n, i, a) => a.indexOf(n) === i && byName.get(n).license !== "MIT").map((n) => `${n} ${byName.get(n).license ?? "not stated"}`).join(", "))
  const all = [...new Set(Object.values(sets).flat())].sort()
  console.log("\nall:", all.join(" "), "|", size(all))
}

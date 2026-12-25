// Behaves like a LaTeX compiler, as far as the runner can tell.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const options = process.argv.slice(2).filter((option) => /^--/.test(option))
const [out, pdf, main] = process.argv.slice(2 + options.length)
console.log(`arguments ${JSON.stringify(process.argv.slice(2))}`)
console.log(`variables ${Object.keys(process.env).sort().join(" ")}`)

const errors = []
function read(path) {
  if (!existsSync(path)) {
    errors.push(`./${main}:1: File \`${path}' not found.`)
    return ""
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line, i) => {
      if (line.includes("\\undefined")) {
        errors.push(`./${path}:${i + 1}: Undefined control sequence.`)
      }
      const input = /\\input\{(.+)\}/.exec(line)
      return input ? read(input[1]) : line
    })
    .join("\n")
}
const source = read(main)
for (const [, name] of source.matchAll(/\\openout (\S+)/g)) {
  writeFileSync(join(out, name), "x")
}
if (/\\mkdir/.test(source)) mkdirSync(join(out, "made"))
const log = pdf.replace(/\.pdf$/, ".log")
writeFileSync(join(out, log), errors.join("\n"))
writeFileSync(join(out, pdf), `%PDF-1.7\n${source}`)
writeFileSync(join(out, pdf.replace(/\.pdf$/, ".synctex.gz")), "synctex")
process.exitCode = errors.length > 0 ? 1 : 0

/**
 * Behaves like a LaTeX compiler, for computers without one. Its PDF shows the
 * text of the main file. These lines of the document make it do something:
 *
 * - `\undefined…` is an error in that line.
 * - `\wait` keeps it running until it is stopped.
 * - `\shell` says in the PDF whether the document may run programs.
 *
 * It is given: `--shell` or `--no-shell`, the PDF and the main file.
 */
import { readFileSync, writeFileSync } from "node:fs"

const [shell, pdf, main] = process.argv.slice(2)
const errors = []
const read = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, i) => {
      if (line.includes("\\undefined")) {
        errors.push(`./${path}:${i + 1}: Undefined control sequence.`)
      }
      const input = /\\input\{(.+)\}/.exec(line)
      if (input) return read(input[1])
      return line === "\\shell" ? `programs ${shell}` : line
    })
const lines = read(main)

if (lines.includes("\\wait")) {
  writeFileSync(`${pdf}.pid`, String(process.pid))
  console.log("waiting")
  setInterval(() => {}, 1000)
} else {
  console.log(errors.join("\n"))
  writeFileSync(pdf.replace(/pdf$/, "log"), errors.join("\n"))
  writeFileSync(pdf, makePdf(lines))
  process.exitCode = errors.length > 0 ? 1 : 0
}

function makePdf(lines) {
  const shown = lines
    .map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) '`)
    .join("\n")
  const content = `BT /F1 12 Tf 16 TL 72 760 Td\n${shown}\nET`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let file = "%PDF-1.7\n"
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(file)
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const start = Buffer.byteLength(file)
  const table = offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")
  return `${file}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
}

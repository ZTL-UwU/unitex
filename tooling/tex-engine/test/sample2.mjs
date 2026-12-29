// Generate a second independent 60-edit sample per book on chapters not
// used in N1's sample: empty lines, line splits, paragraph splits, labels,
// sections, footnotes, figures and links (both add and remove).
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [fixtures, name, dest] = process.argv.slice(2)
const targets = {
  fpga: [
    "fir.tex",
    "cordic.tex",
    "dft.tex",
    "matrix_multiplication.tex",
    "sorting.tex",
  ],
  howell: [
    "ch_altro.tex",
    "ch_altro.tex",
    "ch_direct_policy_optimization.tex",
    "ch_dojo.tex",
    "ch_dojo.tex",
  ],
  hott: [
    "basics.tex",
    "logic.tex",
    "equivalences.tex",
    "hlevels.tex",
    "categories.tex",
  ],
}

const meta = JSON.parse(readFileSync(join(fixtures, name + ".json"), "utf8"))
const bin = readFileSync(join(fixtures, name + ".bin"))
const texts = new Map()
let at = 0
for (const [p, n] of meta.files) {
  if (p.startsWith("/doc/") && p.endsWith(".tex"))
    texts.set(p.slice(5), bin.toString("utf8", at, at + n))
  at += n
}

function pickLine(text, which) {
  const lines = text.split("\n")
  const startLine = Math.floor(lines.length * (which === 0 ? 0.25 : 0.65))
  let envDepth = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const opens = (l.match(/\\begin\{/g) || []).length
    const closes = (l.match(/\\end\{/g) || []).length
    if (
      i >= startLine &&
      envDepth === 0 &&
      /^[A-Z][a-zA-Z0-9 ,.;:-]{55,}\.$/.test(l.trim()) &&
      lines[i + 1]?.trim() === ""
    )
      return i
    envDepth = Math.max(0, envDepth + opens - closes)
  }
  envDepth = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const opens = (l.match(/\\begin\{/g) || []).length
    const closes = (l.match(/\\end\{/g) || []).length
    if (
      i >= startLine &&
      envDepth === 0 &&
      /^[A-Z][a-zA-Z0-9 ,.;:-]{45,}/.test(l.trim()) &&
      !l.includes("\\") &&
      !l.includes("$") &&
      !l.includes("%")
    )
      return i
    envDepth = Math.max(0, envDepth + opens - closes)
  }
  throw Error("No suitable prose line in " + name)
}

function lineOffset(text, lineIndex) {
  let off = 0
  for (let i = 0; i < lineIndex; i++) off = text.indexOf("\n", off) + 1
  return off
}

const edits = []
function addPair(path, line, start, end, insert, addKind, removeKind) {
  const original = texts.get(path).slice(start, end)
  edits.push({ path, line, start, end, insert, kind: addKind })
  edits.push({
    path,
    line,
    start,
    end: start + insert.length,
    insert: original,
    kind: removeKind,
  })
}

const seen = new Map()
const list = targets[name]
for (let s = 0; s < list.length; s++) {
  const path = list[s]
  const which = seen.get(path) ?? 0
  seen.set(path, which + 1)
  const text = texts.get(path)
  const idx = pickLine(text, which)
  const lines = text.split("\n")
  const lineText = lines[idx]
  const startOff = lineOffset(text, idx)
  const endOff = startOff + lineText.length
  const mid = lineText.indexOf(" ", Math.floor(lineText.length / 2))
  if (mid < 0) throw Error("No mid space on " + path + ":" + (idx + 1))
  const afterPara = lines[idx + 1]?.trim() === "" ? endOff + 1 : endOff
  const period = lineText.endsWith(".") ? endOff - 1 : endOff

  addPair(
    path,
    idx + 1,
    afterPara,
    afterPara,
    "\n",
    "empty-add",
    "empty-remove"
  )
  addPair(
    path,
    idx + 1,
    startOff + mid,
    startOff + mid + 1,
    "\n",
    "line-split",
    "line-join"
  )
  addPair(
    path,
    idx + 1,
    startOff + mid,
    startOff + mid + 1,
    "\n\n",
    "par-split",
    "par-join"
  )

  if (s === 0 || s === 2 || s === 4) {
    addPair(
      path,
      idx + 1,
      endOff,
      endOff,
      `\\label{unitex:sample2:${s}}`,
      "label-add",
      "label-remove"
    )
    addPair(
      path,
      idx + 1,
      afterPara,
      afterPara,
      `\n\\section{Sample Section ${s}}\n\n`,
      "section-add",
      "section-remove"
    )
    addPair(
      path,
      idx + 1,
      period,
      period,
      `\\footnote{A brief sample footnote.}`,
      "footnote-add",
      "footnote-remove"
    )
    addPair(
      path,
      idx + 1,
      afterPara,
      afterPara,
      `\n\\begin{figure}[tbp]\\centering\\rule{2cm}{1cm}\\caption{Sample figure ${s}.}\\end{figure}\n\n`,
      "figure-add",
      "figure-remove"
    )
    addPair(
      path,
      idx + 1,
      period,
      period,
      ` \\href{https://example.org/sample2/${s}}{reference}`,
      "link-add",
      "link-remove"
    )
  }
}

if (edits.length !== 60) throw Error("Expected 60 edits, got " + edits.length)
writeFileSync(dest, JSON.stringify(edits, null, 2))
console.log(name, edits.length, "edits written to", dest)

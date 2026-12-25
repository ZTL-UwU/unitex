// Run with TeX Live and Poppler installed. Builds documents with every LaTeX
// engine, and saves their SyncTeX data with what the `synctex` command answers.
// CI has neither, so the tests read what is saved here.
import { execFile } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { gunzipSync, gzipSync } from "node:zlib"

import manifest from "../../../samples/manifest.json" with { type: "json" }

/** What the command said. Pages count from 0, as in the rest of unitex. */
export interface Answers {
  files: string[]
  /** For every line: file, line, and the first box as page, x, y, w, h. */
  lines: [number, number, number[] | null][]
  /** For the middle of every word: page, x, y, word, and the first source. */
  words: [number, number, number, string, Place][]
  /** The same for points all over the page. */
  grid: [number, number, number, Place][]
}
/** File and line. The file is -1 if it is none of the project's. */
type Place = [number, number] | null

// The data names the folder, so it must not be anyone's own.
const folder = "/tmp/unitex-synctex"
const fixtures = new URL("./synctex-fixtures/", import.meta.url)
const run = promisify(execFile)
const synctex = async (...args: string[]) =>
  (await run("synctex", args, { cwd: folder })).stdout

/** At most 8 at a time. */
async function mapAll<T, R>(items: T[], ask: (item: T) => Promise<R>) {
  const results: R[] = []
  let next = 0
  const work = async () => {
    while (next < items.length) {
      const at = next++
      results[at] = await ask(items[at]!)
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  return results
}

async function view(file: string, line: number) {
  const output = await synctex("view", "-i", `${line}:0:${file}`, "-o", pdf)
  const value = (name: string) =>
    Number(new RegExp(`^${name}:(.*)$`, "m").exec(output)?.[1])
  if (!output.includes("Page:")) return null
  // The command gives the bottom of the box.
  const [x, y, w, h] = [value("h"), value("v"), value("W"), value("H")]
  return [value("Page") - 1, x!, y! - h!, w!, h!].map(round)
}

async function edit(page: number, x: number, y: number, files: string[]) {
  const output = await synctex("edit", "-o", `${page + 1}:${x}:${y}:${pdf}`)
  const match = /^Input:(.*)\nLine:(.*)$/m.exec(output)
  if (!match) return null
  const name = match[1]!.replace(`${folder}/./`, "")
  return [files.indexOf(name), Number(match[2])] satisfies Place
}

const pdf = "main.pdf"
const round = (value: number) => Math.round(value * 100) / 100

async function save(name: string, flag: string) {
  try {
    await run(
      "latexmk",
      [
        "-norc",
        "-no-shell-escape",
        "-interaction=nonstopmode",
        "-synctex=1",
        flag,
        "main.tex",
      ],
      { cwd: folder, timeout: 60_000 }
    )
  } catch {
    // Such as a sample whose fonts or tools are not installed here.
    console.log(`${name}: does not build`)
    return
  }
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".tex"))
    .sort()
  const data = gunzipSync(readFileSync(join(folder, "main.synctex.gz")))
  for (const personal of [homedir(), userInfo().username])
    if (data.includes(personal)) throw new Error(`${name} has ${personal}`)

  const lines = files.flatMap((path, file) =>
    readFileSync(join(folder, path), "utf8")
      .trimEnd()
      .split("\n")
      .map((_, at) => ({ path, file, line: at + 1 }))
  )
  const { stdout } = await run("pdftotext", ["-bbox", pdf, "-"], {
    cwd: folder,
  })
  const words: { page: number; x: number; y: number; word: string }[] = []
  const grid: { page: number; x: number; y: number }[] = []
  let page = -1
  for (const text of stdout.split("\n")) {
    const size = /<page width="(.*)" height="(.*)">/.exec(text)
    if (size) {
      page++
      for (let y = 15; y < Number(size[2]); y += 30)
        for (let x = 15; x < Number(size[1]); x += 30) grid.push({ page, x, y })
    }
    const box = /xMin="(.*)" yMin="(.*)" xMax="(.*)" yMax="(.*)">(.*)</.exec(
      text
    )
    if (!box) continue
    const [left, top, right, bottom] = box.slice(1, 5).map(Number)
    const x = round((left! + right!) / 2)
    words.push({ page, x, y: round((top! + bottom!) / 2), word: box[5]! })
  }
  const answers: Answers = {
    files,
    lines: await mapAll(lines, async ({ path, file, line }) => [
      file,
      line,
      await view(path, line),
    ]),
    words: await mapAll(words, async ({ page, x, y, word }) => [
      page,
      x,
      y,
      word,
      await edit(page, x, y, files),
    ]),
    grid: await mapAll(grid, async ({ page, x, y }) => [
      page,
      x,
      y,
      await edit(page, x, y, files),
    ]),
  }
  const write = (extension: string, content: string | Uint8Array) =>
    writeFileSync(
      new URL(name + extension, fixtures),
      gzipSync(content, { level: 9 })
    )
  write(".synctex.gz", data)
  write(".json.gz", JSON.stringify(answers))
  console.log(`${name}: ${lines.length} lines, ${words.length} words`)
}

/**
 * A document whose words say which line they are from: `w12b` is the second word
 * of line 12. So it shows who is right where the command and our reader differ.
 */
function numberedWords() {
  const lines = ["\\documentclass[twocolumn]{article}", "\\begin{document}"]
  const add = (count: number, before = "", after = "") => {
    const words = Array.from(
      { length: count },
      (_, at) => `w${lines.length + 1}${String.fromCharCode(97 + (at % 26))}`
    )
    lines.push(before + words.join(" ") + after)
  }
  for (let section = 0; section < 5; section++) {
    add(3, "\\section{", "}")
    for (const paragraph of [[4, 9, 2, 7, 1, 5], [60], [1], [3, 12, 6, 8]]) {
      for (const count of paragraph) add(count)
      lines.push("")
    }
    add(5, "", " $a + b$")
    add(4, "\\textbf{", "}\\footnote{In the")
    add(6, "", "}")
    add(4)
    lines.push("\\begin{itemize}")
    for (const count of [4, 13, 8]) {
      add(count, "\\item ")
      add(3)
    }
    lines.push("\\end{itemize}")
    add(6)
    lines.push("\\begin{equation}", "x = y", "\\end{equation}")
    add(9)
    lines.push("", "\\begin{tabular}{ll}")
    for (let row = 0; row < 3; row++) add(3, "", " & cell \\\\")
    lines.push("\\end{tabular}", "")
  }
  return [...lines, "\\end{document}", ""].join("\n")
}

const documents: [name: string, prepare: () => void][] = [
  ["words", () => writeFileSync(join(folder, "main.tex"), numberedWords())],
  [
    "paper",
    () => {
      cpSync(new URL("./synctex-paper", import.meta.url), folder, {
        recursive: true,
      })
      cpSync(
        new URL(
          "../../../samples/latex-images/assets/grid.png",
          import.meta.url
        ),
        join(folder, "grid.png")
      )
    },
  ],
  ...manifest.samples
    .filter(
      ({ requirement, expect }) =>
        requirement.language === "latex" && expect === "ok"
    )
    .map((sample): [string, () => void] => [
      sample.id,
      () =>
        cpSync(
          new URL("../../../samples/" + sample.folder, import.meta.url),
          folder,
          { recursive: true }
        ),
    ]),
]

if (existsSync(folder)) throw new Error(`${folder} exists already`)
rmSync(fixtures, { recursive: true, force: true })
mkdirSync(fixtures, { recursive: true })
for (const [name, prepare] of documents) {
  for (const engine of ["pdf", "pdfxe", "pdflua"]) {
    mkdirSync(folder)
    try {
      prepare()
      await save(`${name}-${engine}`, `-${engine}`)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
}

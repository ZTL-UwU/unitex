// Compares sessions of the driver with clean runs. See docs/spikes/N3a-driver.md.
//
//   node prove-driver.ts ENGINE TEXLIVE documents [name...]
//   node prove-driver.ts ENGINE TEXLIVE lua [name...]
//   node prove-driver.ts ENGINE TEXLIVE cjk [name...]
//   node prove-driver.ts ENGINE TEXLIVE open FIXTURES BOOK
//   node prove-driver.ts ENGINE TEXLIVE edit FIXTURES BOOK [updates] [seed]
//
// ENGINE has the format, and TEXLIVE the bundle as the server has it.
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { compareText, differences, type Files } from "./driver-oracle.ts"
import { Bench, loadTools } from "./node-session.ts"
import { proveCjk } from "./prove-cjk.ts"
import { proveLua } from "./prove-lua.ts"
import { documents, mistakes } from "./prove-documents.ts"

const [engineDir, texliveDir, mode, ...rest] = process.argv.slice(2)
if (!engineDir || !texliveDir || !mode) {
  console.log("SKIP prove-driver: supply the engine, TeX Live and what to do")
  process.exit(0)
}
const tools = loadTools(
  texliveDir,
  readFileSync(join(texliveDir, "version"), "utf8").trim(),
  join(engineDir, "lualatex.fmt")
)

/** Fails the script if anything differs. */
function check(name: string, found: readonly string[]) {
  if (found.length > 0) process.exitCode = 1
  console.log(name, found.length > 0 ? found.slice(0, 10) : "no differences")
}

/** Opens a project, exports it, and compares both with a clean run. */
async function open(name: string, files: Files, main: string) {
  const bench = new Bench(tools, files, main)
  const startedAt = performance.now()
  await bench.compile()
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
  const { data } = await bench.session.export(() => false)
  const clean = await bench.clean()
  const mistake = mistakes[name]
  const found = differences(bench.viewer, clean, {
    hasErrors: mistake !== undefined,
    ...mistake,
  })
  if (Buffer.compare(data ?? Buffer.of(), clean.pdf ?? Buffer.of()) !== 0)
    found.push("the exported PDF")
  const pages = `${clean.pages.length} pages in ${seconds} s,`
  check(`${name}: ${pages}`, found)
  if (data) console.log(compareText(bench.viewer, clean, data as Uint8Array))
  bench.close()
}

/** The files of a book, without what its own runs write. */
function loadBook(fixtures: string, name: string) {
  const { files, main } = JSON.parse(
    readFileSync(join(fixtures, `${name}.json`), "utf8")
  ) as { files: [string, number][]; main: string }
  const data = new Uint8Array(readFileSync(join(fixtures, `${name}.bin`)))
  const stem = main.replace(/\.tex$/, "")
  const found: Files = new Map()
  let at = 0
  for (const [path, size] of files) {
    const bytes = data.slice(at, (at += size))
    if (!path.startsWith("/doc/")) continue
    const short = path.slice("/doc/".length)
    if (
      short.startsWith(`${stem}.`) &&
      /\.(?:aux|log|pdf|out|toc|lof|lot|idx|ilg|blg)$/.test(short)
    )
      continue
    let content: string | Uint8Array<ArrayBuffer> = bytes
    if (/\.(?:tex|sty|cls|bib|bst|bbl|cfg|def|clo|ist|txt|ltx)$/.test(path))
      try {
        const options = { fatal: true, ignoreBOM: true }
        content = new TextDecoder("utf-8", options).decode(bytes)
      } catch {
        // It has another encoding.
      }
    found.set(short, content)
  }
  return { files: found, main }
}

interface Edit {
  path: string
  start: number
  end: number
  insert: string
}

/**
 * Divides the edits among so many updates. Most compiles are stopped by the next
 * update, some while they are at work and some before the first page.
 */
async function edit(
  fixtures: string,
  name: string,
  updates: number,
  seed: number
) {
  const { files, main } = loadBook(fixtures, name)
  const edits = JSON.parse(
    readFileSync(join(fixtures, `${name}-edits.json`), "utf8")
  ) as Edit[]
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const bench = new Bench(tools, files, main)
  await bench.compile()
  const ends: Record<string, number> = {}
  let next = 0
  for (let i = 1; i <= updates; i++) {
    const until = Math.round((i * edits.length) / updates)
    const changed = new Set<string>()
    for (; next < until; next++) {
      const { path, start, end, insert } = edits[next]!
      const text = files.get(path) as string
      files.set(path, text.slice(0, start) + insert + text.slice(end))
      changed.add(path)
    }
    bench.update(changed)
    const isLast = i === updates || i === updates >> 1
    await bench.compile(
      isLast || i % 25 === 11 ? undefined : 50 + random() * 4000
    )
    const { end } = bench.viewer
    ends[end] = (ends[end] ?? 0) + 1
    if (isLast) {
      const clean = await bench.clean()
      const found = differences(bench.viewer, clean, {
        hasErrors: !!clean.errors.length,
      })
      if (JSON.stringify(clean.errors) !== JSON.stringify(bench.viewer.errors))
        found.push("errors differ from clean run")
      if (bench.session.stats.differences) found.push("idle check differed")
      check(`${name} after ${i} updates:`, found)
    }
  }
  console.log(ends, bench.session.stats)
  bench.close()
}

if (mode === "cjk") await proveCjk(tools, rest)
else if (mode === "lua") await proveLua(tools, rest)
else if (mode === "documents") {
  const names = rest.length > 0 ? rest : Object.keys(documents)
  for (const name of names)
    await open(name, new Map(Object.entries(documents[name]!)), "main.tex")
} else {
  const [fixtures, book, updates = "100", seed = "1"] = rest
  if (mode === "open") {
    const { files, main } = loadBook(fixtures!, book!)
    await open(book!, files, main)
  } else await edit(fixtures!, book!, +updates, +seed)
}

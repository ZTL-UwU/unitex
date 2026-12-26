// Run from the repository root after building. Only the parent sees the
// server. The sandboxed child has no access to the bundle or system TeX.
import { spawn, execFileSync } from "node:child_process"
import { once } from "node:events"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { startServer } from "../../apps/server/test/server.ts"
import { newProject } from "../../packages/workspace/src/templates.ts"
import { epoch } from "./engine.mjs"

// Emscripten uses the host time zone when converting the source date.
process.env.TZ = "UTC"
const [engine, folder] = process.argv.slice(2).map((p) => resolve(p))
const work = mkdtempSync(join(tmpdir(), "proof-"))
const server = await startServer({ texliveFolder: folder })
const origin = (await server.listen()).replace("ws:", "http:")
const version = readFileSync(join(folder, "version"), "utf8").trim()
const cases = [
  "template",
  "latex-article",
  "latex-engine-lualatex",
  "latex-images",
  "latex-multi-file",
  "latex-index",
  "latex-bibliography-bibtex",
  "latex-bibliography-biber",
  "latex-warning-undefined-reference",
  "fontspec",
  // Macros of MetaPost, and Lua modules under `scripts`.
  "lua-packages",
]
function prepare(name) {
  const project = join(work, name)
  mkdirSync(project)
  if (name === "template") {
    for (const file of newProject("Sample", "latex").files)
      writeFileSync(join(project, file.path), file.text)
  } else if (name === "fontspec") {
    writeFileSync(
      join(project, "main.tex"),
      String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}
\begin{document}With a package.\end{document}`
    )
  } else if (name === "lua-packages") {
    writeFileSync(
      join(project, "main.tex"),
      String.raw`\documentclass{article}
\usepackage{luamplib,citation-style-language}
\begin{document}
Drawn: \begin{mplibcode}
beginfig(1); draw btex Label etex; draw fullcircle scaled 2cm; endfig;
\end{mplibcode}
\end{document}`
    )
  } else cpSync("samples/" + name, project, { recursive: true })
  const native = join(work, "native-" + name)
  cpSync(project, native, { recursive: true })
  const run = (program, ...args) =>
    execFileSync(program, args, {
      cwd: native,
      env: {
        ...process.env,
        TZ: "UTC",
        SOURCE_DATE_EPOCH: String(epoch),
        FORCE_SOURCE_DATE: "1",
      },
    })
  const latex = () =>
    run(
      "lualatex",
      "-no-shell-escape",
      "-halt-on-error",
      "-interaction=nonstopmode",
      "main.tex"
    )
  latex()
  if (name === "template" || name.endsWith("-bibtex")) {
    run("bibtex", "main")
    cpSync(join(native, "main.bbl"), join(project, "main.bbl"))
  }
  if (name === "latex-index") {
    run("makeindex", "main.idx")
    cpSync(join(native, "main.ind"), join(project, "main.ind"))
  }
  latex()
  latex()
  return project
}

function text(path) {
  return execFileSync("pdftotext", [path, "-"], { encoding: "utf8" })
}
let child
try {
  const projects = cases.map(prepare)
  const here = import.meta.dirname
  child = spawn(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=" + here,
      "--allow-fs-read=" + work,
      "--allow-fs-write=" + work,
      "--allow-fs-read=" + join(engine, "host.mjs"),
      "--allow-fs-read=" + join(engine, "host.wasm"),
      join(here, "run.mjs"),
      engine,
      version,
      ...projects,
    ],
    { stdio: ["pipe", "pipe", "inherit"] }
  )
  const exited = once(child, "exit")
  let requests = 0,
    bytes = 0,
    passes = 0
  for await (const line of createInterface({ input: child.stdout })) {
    if (line === "done") {
      const name = cases[Math.floor(passes / 2)]
      const pass = (passes % 2) + 1
      console.log(name, pass, requests, "GETs", bytes, "bytes")
      if (pass === 2) {
        const expected = text(join(work, "native-" + name, "main.pdf"))
        const actual = text(join(work, name, "wasm2.pdf"))
        if (!expected.includes("\f") || actual !== expected)
          throw new Error(
            name + " text or page breaks differ: " + actual + " vs " + expected
          )
        console.log(
          name,
          expected.split("\f").length - 1,
          "pages, identical text"
        )
      }
      requests = bytes = 0
      passes++
      continue
    }
    if (!/^[0-9a-f]{64}$/.test(line))
      throw new Error("Unexpected request: " + line)
    const response = await fetch(origin + "/api/v1/texlive/" + line, {
      redirect: "error",
    })
    if (!response.ok) throw new Error("HTTP " + response.status)
    const data = await response.bytes()
    requests++
    bytes += data.length
    const length = Buffer.alloc(4)
    length.writeUInt32LE(data.length)
    child.stdin.write(length)
    child.stdin.write(data)
  }
  if ((await exited)[0] !== 0 || passes !== 2 * cases.length)
    throw new Error("Incomplete proof")
} finally {
  child?.kill()
  await server.close()
  rmSync(work, { recursive: true, force: true })
}

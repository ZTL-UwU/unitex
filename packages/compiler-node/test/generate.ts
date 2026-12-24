// Run with TeX Live installed. CI reads the saved excerpts.
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import { join } from "node:path"

import { parseLatexLog } from "../src/latex-log.ts"
import manifest from "../../../samples/manifest.json" with { type: "json" }

for (const sample of manifest.samples) {
  if (sample.requirement.language !== "latex" || !sample.diagnostics.length)
    continue
  for (const engine of ["pdf", "pdfxe", "pdflua"]) {
    for (const located of [false, true]) {
      const cwd = mkdtempSync(join(tmpdir(), "latex-log-"))
      try {
        cpSync(
          new URL("../../../samples/" + sample.folder, import.meta.url),
          cwd,
          { recursive: true }
        )
        const result = spawnSync(
          "latexmk",
          [
            "-norc",
            "-no-shell-escape",
            "-interaction=nonstopmode",
            ...(located ? ["-file-line-error"] : []),
            "-" + engine,
            sample.requirement.main,
          ],
          { cwd, timeout: 60000 }
        )
        if (result.error) throw result.error
        if ((result.status === 0) !== (sample.expect === "ok"))
          throw Error(sample.id)
        const log = readFileSync(join(cwd, "main.log"), "utf8")
        // Check the complete log too, before removing repeated startup output.
        const items = parseLatexLog(log, {
          files: sample.diagnostics.map((d) => d.path),
        })
        for (const d of sample.diagnostics) {
          assert(
            items.some(
              (item) =>
                item.severity === d.severity &&
                item.file?.in === "project" &&
                item.file.path === d.path &&
                item.range?.line === d.line
            ),
            sample.id + " " + engine
          )
        }
        // Keep the main file opening and the body, skipping repeated startup banners.
        const start = log.indexOf("(./main.tex")
        const backend = log.search(/^\([^\n]*\/l3backend\//m)
        const body =
          backend >= 0 && sample.id === "latex-error-undefined-command"
            ? backend
            : log.search(
                /^(?:! |\.\/main\.tex:|LaTeX Warning:|\("?\.\/chapters\/|This is an intentionally)/m
              )
        if (start < 0 || body < 0) throw Error(sample.id)
        const end = log.search(/^(?:Here is how much|\[1$|\) \[1$)/m)
        const excerpt = (
          log.slice(start, log.indexOf("\n", start) + 1) +
          log.slice(body, end < 0 ? undefined : end)
        )
          .replaceAll(homedir(), "/home/user")
          .replaceAll(userInfo().username, "user")
          .replaceAll(cwd, "/build")
          .replace(/[ \t\r]+$/gm, "")
        const name =
          sample.id + "-" + engine + (located ? "-located" : "") + ".txt"
        writeFileSync(
          new URL("./fixtures/" + name, import.meta.url),
          excerpt.trimEnd() + "\n"
        )
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    }
  }
}

// Exercise page breaks on both sides of nested inputs. Beamer expands each
// frame at its closing line, so the log points there instead of at the macro.
for (const [name, engine] of [
  ["beamer", "xelatex"],
  ["acmart", "pdflatex"],
  ["scrbook", "lualatex"],
] as const) {
  const frame = name === "beamer"
  const wrap = (text: string) =>
    frame ? "\\begin{frame}\n" + text + "\n\\end{frame}" : text
  const preamble =
    name === "acmart"
      ? "\\documentclass[sigconf,nonacm]{acmart}"
      : "\\documentclass{" + name + "}"
  const files = {
    "main.tex":
      preamble +
      "\n\\begin{document}" +
      (name === "acmart" ? "\\title{T}\\author{A}\\maketitle" : "") +
      "\n\\input{chapters/one}\n" +
      wrap("See \\ref{main:none}.\n\\badmain") +
      "\n\\end{document}",
    "chapters/one.tex":
      wrap("One") +
      "\n\\clearpage\\input{chapters/deep/inner}\n" +
      wrap("See \\ref{one:none}.\n\\badone") +
      "\n\\clearpage",
    "chapters/deep/inner.tex":
      wrap("Inner") +
      "\n\\clearpage\n" +
      wrap("See \\ref{inner:none}.\n\\badinner") +
      "\n\\clearpage",
  }
  for (const located of [false, true]) {
    const cwd = mkdtempSync(join(tmpdir(), "nested-"))
    try {
      mkdirSync(join(cwd, "chapters/deep"), { recursive: true })
      for (const [path, source] of Object.entries(files))
        writeFileSync(join(cwd, path), source)
      const result = spawnSync(
        engine,
        [
          "-no-shell-escape",
          "-interaction=nonstopmode",
          ...(located ? ["-file-line-error"] : []),
          "main.tex",
        ],
        { cwd, timeout: 60000 }
      )
      if (result.error) throw result.error
      const log = readFileSync(join(cwd, "main.log"), "utf8")
      const start = log.indexOf("(./chapters/one.tex")
      const main = log.indexOf("main:none", start)
      const last = log.indexOf("whatever was undefined.", main)
      assert(start >= 0 && main > start && last > main)
      const excerpt =
        "(./main.tex\n" +
        log
          .slice(start, log.indexOf("\n", last))
          .replace(/\{\/[^{}]*\}/g, "{font}")
          .replace(/\(\/[^\n]*\//g, "(./")
          .replace(/[ \t\r]+$/gm, "")
      assert(
        !excerpt.includes(homedir()) &&
          !excerpt.includes(userInfo().username) &&
          !excerpt.includes(cwd)
      )
      writeFileSync(
        new URL(
          "./fixtures/" +
            name +
            "-" +
            engine +
            (located ? "-located" : "") +
            ".txt",
          import.meta.url
        ),
        excerpt.trimEnd() + "\n"
      )
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
}

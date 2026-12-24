// node scripts/build.mjs [bundled|vendor|naive ...]
import { cpSync, mkdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { closure } from "./grammars.mjs"

const root = join(import.meta.dirname, "..")
const pkg = (name) => dirname(fileURLToPath(import.meta.resolve(name)))
const lib = join(pkg("modern-monaco/core"))

// The library builds these paths itself, with the versions it was built against.
rmSync(join(root, "public"), { recursive: true, force: true })
const out = (path) => {
  mkdirSync(join(root, "public", path), { recursive: true })
  return join(root, "public", path)
}
for (const f of ["editor-core.mjs", "editor-worker.mjs", "editor-worker-main.mjs"])
  cpSync(join(lib, f), join(out("vendor/modern-monaco@0.5.0"), f))
for (const name of new Set([...closure("latex", 1), "typst", "bibtex", "r"]))
  cpSync(join(pkg("tm-grammars-lib"), "grammars", `${name}.json`), join(out("tm-grammars@1.31.15/grammars"), `${name}.json`))
for (const name of ["github-light", "github-dark"])
  cpSync(join(pkg("tm-themes-lib"), "themes", `${name}.json`), join(out("tm-themes@1.12.2/themes"), `${name}.json`))

const variants = process.argv.slice(2)
for (const VARIANT of variants.length ? variants : ["bundled", "vendor", "naive", "monaco-editor"]) {
  console.log(`\n== ${VARIANT}`)
  const run = spawnSync(join(root, "node_modules/.bin/vite"), ["build"], { cwd: root, stdio: "inherit", env: { ...process.env, VARIANT } })
  if (run.status) process.exit(run.status)
}

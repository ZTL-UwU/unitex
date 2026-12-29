import { globSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { expect, test } from "vitest"

const root = join(import.meta.dirname, "..")
const folder = "tooling/tex-engine/"
const files = globSync(folder + "**/*", { cwd: root, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(root, join(entry.parentPath, entry.name)))
  .map((file) => file.replaceAll("\\", "/"))
  .concat(".github/workflows/tex-engine.yml")

/** What names the app's other LaTeX engine: its recipe, package, driver or fork. */
const otherEngine = /rtex|realtime-tex|\brust|\bcargo\b/i

// Three files of Lua are from realtime-tex. Their licence wants its notice.
const allowed = [
  /^-- Taken from tex\/rtex-dl(-walk|-fonts)?\.lua of realtime-tex, https:\/\/github\.com\/HenryXiaoYang\/realtime-tex\.$/,
  /^-- Copyright \(c\) 2026 Henry Yang and the realtime-tex contributors$/,
]
const alsoAllowed: Record<string, RegExp> = {
  "tooling/tex-engine/README.md":
    /^\| `tex\/` .* The three `page-list` files come from realtime-tex, under the MIT licence\./,
  "tooling/tex-engine/package.md":
    /^\| `tex\/page-list\.lua`.* From realtime-tex, changed by unitex/,
  "tooling/tex-engine/notices.mjs":
    /^ {4}"(tex\/page-list\.lua, .* from realtime-tex|Taken from https:\/\/github\.com\/HenryXiaoYang\/realtime-tex and changed by unitex .*)",$/,
}

test("our TeX engine needs nothing of the other LaTeX engine", () => {
  expect(files.length).toBeGreaterThan(30)
  const found = files.flatMap((file) =>
    readFileSync(join(root, file), "utf8")
      .split("\n")
      .filter(
        (line) =>
          otherEngine.test(line) &&
          !(file.endsWith(".lua") && allowed.some((r) => r.test(line))) &&
          !alsoAllowed[file]?.test(line)
      )
      .map((line) => `${file}: ${line.slice(0, 120)}`)
  )
  expect(found).toEqual([])
})

test("its recipe and tests read only the TeX Live reader outside their folder", () => {
  const outside = new Set<string>()
  for (const file of files) {
    if (!/\.(mjs|sh|py)$/.test(file)) continue
    const text = readFileSync(join(root, file), "utf8")
    // Imports, and paths from the recipe's folder in the shell scripts.
    for (const [, path] of text.matchAll(/(?:from |import\()"(\.[^"]+)"/g)) {
      const target = relative(root, resolve(root, file, "..", path!))
      if (!target.replaceAll("\\", "/").startsWith(folder)) outside.add(target)
    }
    for (const [, path] of text.matchAll(/\$recipe\/(\.\.[^"\s]+)/g))
      outside.add(relative(root, resolve(root, folder, path!)))
  }
  expect([...outside].map((path) => path.replaceAll("\\", "/"))).toEqual([
    "tooling/texlive/lookup.mjs",
  ])
})

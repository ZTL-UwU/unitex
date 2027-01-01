import { existsSync, globSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import parse from "spdx-expression-parse"

import {
  luaEngineNames,
  luaEngines,
  type EngineFolders,
  type LuaEngineName,
} from "./licence-engines.ts"

const allowed = new Set([
  "MIT",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "OFL-1.1",
  "BlueOak-1.0.0",
  "CC-BY-4.0",
  "CC0-1.0",
])

function accepts(term: parse.Info): boolean {
  if ("license" in term)
    return !term.exception && !term.plus && allowed.has(term.license)
  return term.conjunction === "or"
    ? accepts(term.left) || accepts(term.right)
    : accepts(term.left) && accepts(term.right)
}

export function permitted(expression: string): boolean {
  try {
    return accepts(parse(expression))
  } catch {
    return false
  }
}

// These files describe additional terms, not blanket exceptions for packages.
// Any upgrade must be reviewed again, even when package.json hasn't changed terms.
const reviewed = new Map([
  [
    "pdfjs-dist@6.5.438/standard_fonts/LICENSE_LIBERATION",
    "GPL fonts, blocked separately in output",
  ],
  [
    "tm-grammars@1.34.1/NOTICE",
    "Only the editor's generated selection may ship",
  ],
  [
    "dompurify@3.4.17/LICENSE-MPL",
    "MPL mentions GPL, we use the Apache-2.0 alternative",
  ],
  [
    "isbot@5.2.6/package.json",
    "Unlicense, public domain. Only the router's server code uses it, not in the build",
  ],
])

/** What a package does not say about itself, but contains. */
const refused = new Map([
  [
    "tinymist-web@0.15.14",
    "its WebAssembly contains typst-ansi-hl 0.5.0 (EUPL-1.2) and ansi_colours 1.2.3 (LGPL-3.0-or-later)",
  ],
])

const gpl =
  /\b[AL]?GPL(?:v?\d|\b)|GNU\s+(?:(?:Affero|Lesser|Library)\s+)?General\s+Public\s+Licen[cs]e|gnu\.org\/licenses\/(?:old-licenses\/)?[al]?gpl/i

interface Package {
  name: string
  version: string
  license?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

function dependency(dir: string, name: string): string | undefined {
  for (;;) {
    const path = join(dir, "node_modules", name)
    if (existsSync(join(path, "package.json"))) return realpathSync(path)
    if (dirname(dir) === dir) return
    dir = dirname(dir)
  }
}

export function packages(root: string) {
  const checked = new Map<string, string>()
  const engine = join(root, "packages/compiler-texyon")
  const wasm = dependency(engine, "@texyon/wasm")
  const luaDriver = (name: LuaEngineName): EngineFolders => {
    const driver = join(root, "packages/compiler-" + name)
    const pkg = "@unitex/" + luaEngines[name].package
    return { driver, engine: dependency(driver, pkg) }
  }
  const lua = { rtex: luaDriver("rtex"), tex: luaDriver("tex") }
  /** The only folder that may depend on each engine. */
  const drivers = [
    { name: "@texyon/wasm", driver: engine, engine: wasm },
    ...luaEngineNames.map((name) => ({
      name: "@unitex/" + luaEngines[name].package,
      ...lua[name],
    })),
  ]
  function visit(dir: string, parent = ""): string {
    const seen = checked.get(dir)
    if (seen) return seen
    const pkg = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8")
    ) as Package
    const id = pkg.name + "@" + pkg.version
    const chain = parent ? parent + " -> " + id : id
    checked.set(dir, chain)
    const external = relative(root, dir).split(sep).includes("node_modules")
    const reason = refused.get(id)
    if (reason) throw new Error(`${chain}: ${reason}.`)
    const isEngine = drivers.some(({ engine }) => engine === dir)
    if (
      !isEngine &&
      !permitted(pkg.license ?? "") &&
      !reviewed.has(id + "/package.json")
    ) {
      throw new Error(
        `${chain}/package.json: ${pkg.license ?? "missing licence"}. Replace or review this exact version.`
      )
    }
    if (!isEngine) {
      for (const file of globSync(external ? "**/*" : "*", {
        cwd: dir,
        exclude: ["node_modules/**", "**/node_modules/**"],
        withFileTypes: true,
      })) {
        if (
          !file.isFile() ||
          !/(?:^|[._/-])(?:licen[cs]es?|copying|notice|third[-_]?party[-_]?notices?)/i.test(
            relative(dir, join(file.parentPath, file.name)).split(sep).join("/")
          )
        )
          continue
        const path = join(file.parentPath, file.name)
        const local = relative(dir, path).split(sep).join("/")
        if (
          reviewed.has(id + "/" + local) ||
          (drivers.some(({ driver }) => driver === dir) &&
            local === "THIRD_PARTY_NOTICES.txt")
        )
          continue
        const text = readFileSync(path, "utf8")
        // A permissive header cannot vouch for a second embedded licence.
        const body = text.replace(
          /SPDX-License-Identifier:\s*([^\r\n*]+)/gi,
          (_, value: string) => {
            const expression = value.trim()
            if (!permitted(expression))
              throw new Error(
                `${chain}/${local}: ${expression}. Review the licence.`
              )
            return ""
          }
        )
        const match = body.match(gpl)
        const alternative =
          pkg.license?.includes(" OR ") &&
          gpl.test(pkg.license) &&
          permitted(pkg.license) &&
          !local.includes("/") &&
          !/^notice/i.test(local)
        if (match && !alternative) {
          throw new Error(
            `${chain}/${local}: ${match[0]}. Remove or replace this dependency.`
          )
        }
      }
    }
    // An optional peer only ships if something of ours depends on it, and then
    // it is checked from there. Better Auth names Vitest, which we only test with.
    const peers = Object.keys(pkg.peerDependencies ?? {}).filter(
      (name) => !pkg.peerDependenciesMeta?.[name]?.optional
    )
    for (const name of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...Object.fromEntries(peers.map((peer) => [peer, ""])),
    })) {
      const child = dependency(dir, name)
      // A hoisted copy can have several parents. Check every edge, even
      // when we already visited the engine through its approved driver.
      if (
        child &&
        drivers.some(
          (known) =>
            (child === known.engine || name === known.name) &&
            dir !== known.driver
        )
      )
        throw new Error(
          `${chain} -> ${name}: only its driver may depend on this engine.`
        )
      if (child) visit(child, chain)
      else if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name])
        throw new Error(
          `${chain} -> ${name}: missing package. Run bun install.`
        )
    }
    return chain
  }
  function check() {
    for (const file of globSync("{apps,packages}/*/package.json", {
      cwd: root,
    }))
      visit(dirname(join(root, file)))
  }
  return { check, visit, engine, wasm, lua }
}

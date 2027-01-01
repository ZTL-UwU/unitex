import { existsSync, globSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Output } from "./licence-manifest.ts"
import { sourceOffers, textOf } from "./notices.ts"

/** The LaTeX engines that a build can have, as in the names of their drivers. */
export type EngineName = "rtex" | "tex" | "texyon"

/** Those with LuaTeX, which come as a package from a release of ours. */
export const luaEngines = {
  rtex: {
    title: "realtime-tex",
    package: "rtex-engine",
    scripts: ["host.mjs", "tex/**/*"],
    binaries: ["core.wasm", "host.wasm", "hash.wasm"],
    notices: ["NOTICES.txt", "NOTICES-rust.html"],
    /** What only its driver says. */
    mark: /@unitex\/rtex-engine|createRtexDriver|\brtex-worker-[\w-]+\.js/,
  },
  tex: {
    title: "unitex's TeX engine",
    package: "tex-engine",
    scripts: ["luatex.mjs", "protocol.mjs", "sources.mjs", "tex/**/*"],
    binaries: ["luatex.wasm"],
    notices: ["NOTICES.txt"],
    mark: /@unitex\/tex-engine|createTexDriver|\btex-worker-[\w-]+\.js/,
  },
} as const
export type LuaEngineName = keyof typeof luaEngines
export const luaEngineNames = Object.keys(luaEngines) as LuaEngineName[]

/** Where the driver is, and its engine if it is installed. */
export interface EngineFolders {
  driver: string
  engine: string | undefined
}

/** Both drivers have the same file, so a build has it once. It is not GPL. */
export const makeindexOf = (driver: string) =>
  join(driver, "makeindex/makeindex.wasm")

// GPLv3 §§4–6, in particular §6(d) for downloads. Keep the complete notices
// (including Rust's) and check the directions independently of the copy we ship.
export function checkOffers(
  dir: string,
  engines: Partial<Record<LuaEngineName, EngineFolders>>,
  texyon?: string
) {
  const path = join(dir, "third-party-notices.txt")
  const text = existsSync(path) ? textOf(path) : ""
  const lists: Record<string, string> = {}
  const required: string[] = []
  if (texyon) required.push(texyon)
  const tags: string[] = []
  for (const name of luaEngineNames) {
    const { driver, engine } = engines[name] ?? {}
    if (!driver || !engine) continue
    const { package: pkg, notices } = luaEngines[name]
    const list = join(driver, "THIRD_PARTY_NOTICES.txt")
    const { version } = JSON.parse(
      readFileSync(join(engine, "package.json"), "utf8")
    ) as { version: string }
    lists[pkg] = list
    tags.push(`${pkg}-${version}`)
    required.push(list, ...notices.map((file) => join(engine, file)))
  }
  const offers = sourceOffers(lists, texyon)
  if (!text.startsWith(offers + "\n"))
    throw new Error(`${path}: missing source offer at the top`)
  for (const tag of tags)
    if (
      !(offers + "\n").includes(
        `https://github.com/ZTL-UwU/unitex/releases/tag/${tag}\nas ${tag}-source.tar\n`
      )
    )
      throw new Error(`${path}: missing source offer for ${tag}`)
  for (const file of required) {
    const expected = textOf(file)
    if (!expected || !text.includes(expected))
      throw new Error(`${path}: missing notices from ${file}`)
  }
}

// Our isolation rule (ARCHITECTURE, Licensing). The loader imports the driver,
// which references the binaries and the worker with the scripts of the engine.
export function checkEngine(
  name: LuaEngineName,
  shell: string,
  dir: string,
  files: Record<string, Output>,
  { driver, engine }: EngineFolders,
  outputs: ReadonlySet<string>
) {
  const { package: pkg, scripts, binaries } = luaEngines[name]
  if (!engine) throw new Error(`Missing @unitex/${pkg}`)
  const entries = Object.entries(files)
  function containing(path: string) {
    const matches = entries.filter(([, file]) =>
      file.sources.some((source) => resolve(shell, source) === path)
    )
    if (matches.length !== 1) throw new Error(`Expected one output for ${path}`)
    return matches[0]!
  }
  const [, loader] = containing(join(shell, `src/load-${name}.ts`))
  const [chunk, code] = containing(join(driver, "src/driver.ts"))
  if (!loader.dynamicImports?.includes(chunk))
    throw new Error(`${chunk}: expected a dynamic import from load-${name}.ts`)
  const [worker, script] = containing(join(driver, `src/${name}-worker.ts`))
  const modules = new Set(
    script.sources.map((source) => resolve(shell, source))
  )
  for (const pattern of scripts) {
    const found = globSync(pattern, { cwd: engine, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => join(file.parentPath, file.name))
    // Without a file of this name, it has to be missing too.
    for (const file of found.length > 0 ? found : [join(engine, pattern)])
      if (!modules.has(file)) throw new Error(`${worker}: missing ${file}`)
  }
  const allowed = new Set([chunk, worker])
  for (const binary of [
    ...binaries.map((file) => join(engine, file)),
    makeindexOf(driver),
  ]) {
    const bytes = readFileSync(binary)
    const asset = code.imports.find(
      (name) =>
        outputs.has(name) &&
        name.endsWith(".wasm") &&
        bytes.equals(readFileSync(join(dir, name)))
    )
    if (!asset) throw new Error(`Missing or changed engine file ${binary}`)
    allowed.add(asset)
  }
  if (!code.imports.includes(worker))
    throw new Error(`Missing worker reference ${worker}`)
  for (const name of allowed)
    if (!outputs.has(name)) throw new Error(`Missing engine output ${name}`)
  for (const name of outputs)
    if (!allowed.has(name)) throw new Error(`Unexpected engine output ${name}`)
  for (const [name, file] of entries) {
    if (allowed.has(name)) continue
    // The other driver may refer to MakeIndex too, and to nothing else.
    const isOther = isDriver(shell, file)
    const own = new Set(
      [...allowed].filter(
        (name) => !isOther || !isMakeindex(shell, files[name]!)
      )
    )
    if (
      file.imports.some((target) => own.has(target)) ||
      file.dynamicImports?.some(
        (target) => own.has(target) && (file !== loader || target !== chunk)
      )
    )
      throw new Error(`${name}: unexpected import of the engine`)
  }
}

/** Of one of the two engines that run MakeIndex. */
const isDriver = (shell: string, { sources }: Output) =>
  sources.some((source) =>
    /[\\/]compiler-r?tex[\\/]src[\\/]driver\.ts$/.test(resolve(shell, source))
  )

const isMakeindex = (shell: string, { sources }: Output) =>
  sources.every((source) =>
    /[\\/]compiler-r?tex[\\/]makeindex[\\/]makeindex\.wasm$/.test(
      resolve(shell, source)
    )
  )

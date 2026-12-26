import { existsSync, globSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Output } from "./licence-manifest.ts"
import { textOf } from "./notices.ts"

// GPLv3 §§4–6, in particular §6(d) for downloads. Keep the complete notices
// (including Rust's) and check the directions independently of the copy we ship.
function checkOffer(dir: string, driver: string, engine: string) {
  const path = join(dir, "third-party-notices.txt")
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const { version } = JSON.parse(
    readFileSync(join(engine, "package.json"), "utf8")
  ) as { version: string }
  const tag = "rtex-engine-" + version
  const offer = `https://github.com/ZTL-UwU/unitex/releases/tag/${tag}\nas ${tag}-source.tar\n`
  if (!text.includes(offer))
    throw new Error(`${path}: missing source offer for ${tag}`)
  for (const file of [
    join(driver, "THIRD_PARTY_NOTICES.txt"),
    join(engine, "NOTICES.txt"),
    join(engine, "NOTICES-rust.html"),
  ]) {
    const expected = textOf(file).replace(/\r\n?/g, "\n")
    if (!expected || !text.includes(expected))
      throw new Error(`${path}: missing notices from ${file}`)
  }
}

// Our isolation rule (RTEX_MIGRATION, Licences). The loader imports the driver,
// which references the three binaries and the worker containing host.mjs and tex/.
export function checkRtex(
  shell: string,
  dir: string,
  files: Record<string, Output>,
  driver: string,
  engine: string | undefined,
  outputs: Set<string>
) {
  if (!engine) throw new Error("Missing @unitex/rtex-engine")
  const entries = Object.entries(files)
  function containing(path: string) {
    const matches = entries.filter(([, file]) =>
      file.sources.some((source) => resolve(shell, source) === path)
    )
    if (matches.length !== 1) throw new Error(`Expected one output for ${path}`)
    return matches[0]!
  }
  const [, loader] = containing(join(shell, "src/load-rtex.ts"))
  const [chunk, code] = containing(join(driver, "src/driver.ts"))
  if (!loader.dynamicImports?.includes(chunk))
    throw new Error(`${chunk}: expected a dynamic import from load-rtex.ts`)
  const [worker, script] = containing(join(driver, "src/rtex-worker.ts"))
  const modules = new Set(
    script.sources.map((source) => resolve(shell, source))
  )
  for (const file of [
    "host.mjs",
    ...globSync("tex/**/*", { cwd: engine, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => join(file.parentPath, file.name)),
  ]) {
    if (!modules.has(resolve(engine, file)))
      throw new Error(`${worker}: missing ${file}`)
  }
  const allowed = new Set([chunk, worker])
  for (const binary of ["core.wasm", "host.wasm", "hash.wasm"]) {
    const bytes = readFileSync(join(engine, binary))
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
    if (
      file.imports.some((target) => allowed.has(target)) ||
      file.dynamicImports?.some(
        (target) => allowed.has(target) && (file !== loader || target !== chunk)
      )
    )
      throw new Error(`${name}: unexpected import of the engine`)
  }
  checkOffer(dir, driver, engine)
}

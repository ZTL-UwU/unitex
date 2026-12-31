// Single configuration spot for locating the checkpoint engine's files in tests.
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"

/** Filenames expected inside the engine bundle / helper directories. */
export const ENGINE_FILES = {
  glue: "luatex.mjs",
  wasm: "luatex.wasm",
  format: "lualatex.fmt",
  protocol: "protocol.mjs",
  sources: "sources.mjs",
  pagesLua: "pages.lua",
  pageListLua: [
    "page-list.lua",
    "page-list-walk.lua",
    "page-list-fonts.lua",
    "page-list-drawings.lua",
  ] as const,
} as const

/** Default repository directory holding `protocol.mjs`, `sources.mjs`. */
export const DEFAULT_ADAPTER_DIR = resolve(
  import.meta.dirname,
  "../../../tooling/tex-engine"
)

export interface EngineLayout {
  /** Directory with `luatex.mjs`, `luatex.wasm`, `lualatex.fmt`. */
  readonly engineDir: string
  /** Directory with the page-list Lua files (`ENGINE_FILES.pageListLua`). */
  readonly luaDir: string
  /** Directory with `protocol.mjs`, `sources.mjs`. */
  readonly adapterDir: string
  /** Directory with book fixtures (`{fpga,howell,hott}.{bin,json}` and `*-edits.json`). */
  readonly fixturesDir: string
}

/**
 * Resolves engine and fixture paths from CLI arguments or environment variables.
 *
 * Accepts either:
 * - A single combined folder containing all engine files (`engineDir`), or
 * - Separate `engineDir`, `luaDir`, and optional `adapterDir` (defaulting to
 *   `DEFAULT_ADAPTER_DIR` when `protocol.mjs` is not inside `engineDir`).
 */
export function resolveEngineLayout(options?: {
  engineDir?: string
  luaDir?: string
  fixturesDir?: string
  book?: string
  edits?: boolean
  adapterDir?: string
}): EngineLayout | null {
  const engineDir = options?.engineDir ?? process.env.UNITEX_TEX_ENGINE_DIR
  const fixturesDir =
    options?.fixturesDir ?? process.env.UNITEX_TEX_FIXTURES_DIR
  if (!engineDir || !fixturesDir) return null

  const adapterDir =
    options?.adapterDir ??
    process.env.UNITEX_TEX_ADAPTER_DIR ??
    (existsSync(join(engineDir, ENGINE_FILES.protocol))
      ? engineDir
      : DEFAULT_ADAPTER_DIR)

  const luaDir =
    options?.luaDir ??
    process.env.UNITEX_TEX_LUA_DIR ??
    (existsSync(join(engineDir, ENGINE_FILES.pageListLua[0]))
      ? engineDir
      : join(adapterDir, "tex"))

  if (
    !existsSync(join(engineDir, ENGINE_FILES.wasm)) ||
    !existsSync(join(engineDir, ENGINE_FILES.glue)) ||
    !existsSync(join(engineDir, ENGINE_FILES.format)) ||
    !existsSync(join(adapterDir, ENGINE_FILES.protocol)) ||
    !existsSync(join(adapterDir, ENGINE_FILES.sources)) ||
    !existsSync(join(luaDir, ENGINE_FILES.pagesLua)) ||
    !ENGINE_FILES.pageListLua.every((f) => existsSync(join(luaDir, f))) ||
    !existsSync(join(fixturesDir, (options?.book ?? "fpga") + ".bin")) ||
    !existsSync(join(fixturesDir, (options?.book ?? "fpga") + ".json")) ||
    (options?.edits &&
      !existsSync(join(fixturesDir, options.book + "-edits.json")))
  ) {
    return null
  }

  return { engineDir, luaDir, adapterDir, fixturesDir }
}

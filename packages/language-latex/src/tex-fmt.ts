/**
 * The entry of tex-fmt's package waits for its WebAssembly at the top level.
 * Because of that, the bundler would divide the whole app in another way, and
 * the first page would load the engines. So this takes the two files behind it,
 * which the package does not export.
 */
import wasmUrl from "../node_modules/tex-fmt/tex_fmt_bg.wasm?url"

/** Takes a text and the settings as TOML. */
export type TexFmt = (text: string, config: string) => { output: string }

interface Glue {
  main: TexFmt
  __wbg_set_wasm(exports: WebAssembly.Exports): void
}

export async function loadTexFmt(): Promise<TexFmt> {
  const [glue, response] = await Promise.all([
    // @ts-expect-error It has no types.
    import("../node_modules/tex-fmt/tex_fmt_bg.js") as Promise<Glue>,
    fetch(wasmUrl),
  ])
  if (!response.ok) throw new Error(`${wasmUrl}: ${response.status}`)
  // Not while it arrives, because that needs a server that knows its type.
  const { instance } = await WebAssembly.instantiate(
    await response.arrayBuffer(),
    { "./tex_fmt_bg.js": glue as unknown as WebAssembly.ModuleImports }
  )
  glue.__wbg_set_wasm(instance.exports)
  const start = instance.exports["__wbindgen_start"] as () => void
  start()
  return glue.main
}

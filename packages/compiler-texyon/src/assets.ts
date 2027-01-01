/// <reference types="vite/client" />
import bibtexUrl from "../node_modules/@unitex/bibtex/assets/bibtex.wasm?url&no-inline"
// By path, because the package does not export them.
import packUrl from "../node_modules/@texyon/wasm/dist/texyon-pack.tar.gz?url&no-inline"
import moduleUrl from "../node_modules/@texyon/wasm/dist/texyon_wasm.wasm?url&no-inline"
import engineUrl from "./texyon-engine-worker.ts?worker&url"

const styles = import.meta.glob<string>("../assets/bst/*.bst", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
})

/** Absolute addresses. In a worker, a relative one would mean another file. */
export interface AssetUrls {
  /** The script of the engine's own worker. */
  engine: string
  /** The engine and the files it starts with. */
  module: string
  pack: string
  bibtex: string
  /** BibTeX styles by file name. */
  styles: Record<string, string>
}

export function assetUrls(): AssetUrls {
  const absolute = (url: string) => new URL(url, location.href).href
  return {
    engine: absolute(engineUrl),
    module: absolute(moduleUrl),
    pack: absolute(packUrl),
    bibtex: absolute(bibtexUrl),
    styles: Object.fromEntries(
      Object.entries(styles).map(([path, url]) => [
        path.split("/").at(-1)!,
        absolute(url),
      ])
    ),
  }
}

// By path, so that Vite gives the addresses of files and not their contents.
import bibtexUrl from "../node_modules/@unitex/bibtex/assets/bibtex.wasm?url&no-inline"
import engineUrl from "../node_modules/@unitex/tex-engine/luatex.wasm?url&no-inline"
import indexUrl from "../makeindex/makeindex.wasm?url&no-inline"

/** Absolute addresses. In a worker, a relative one would mean another file. */
export interface AssetUrls {
  BibTeX: string
  MakeIndex: string
  engine: string
}

export function assetUrls(): AssetUrls {
  const absolute = (url: string) => new URL(url, location.href).href
  return {
    BibTeX: absolute(bibtexUrl),
    MakeIndex: absolute(indexUrl),
    engine: absolute(engineUrl),
  }
}

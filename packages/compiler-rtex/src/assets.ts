// Keep the URL in this lazy driver. Sharing the URL module with Texyon
// creates a third script that the offline build would preload.
import bibtexUrl from "../node_modules/@unitex/bibtex/assets/bibtex.wasm?no-inline&url"
import indexUrl from "../makeindex/makeindex.wasm?url&no-inline"
import type { Setup } from "./messages.ts"
// By path, so that Vite gives the addresses of files and not their contents.
import coreUrl from "../node_modules/@unitex/rtex-engine/core.wasm?url&no-inline"
import hashUrl from "../node_modules/@unitex/rtex-engine/hash.wasm?url&no-inline"
import hostUrl from "../node_modules/@unitex/rtex-engine/host.wasm?url&no-inline"

/** Absolute addresses. In a worker, a relative one would mean another file. */
export interface AssetUrls {
  BibTeX: string
  MakeIndex: string
  /** LuaTeX. */
  host: string
  /** realtime-tex. */
  core: string
  /** Checksums of memory. */
  hash: string
}

export function assetUrls(): Setup["urls"] {
  const absolute = (url: string) => new URL(url, location.href).href
  return {
    BibTeX: absolute(bibtexUrl),
    MakeIndex: absolute(indexUrl),
    host: absolute(hostUrl),
    core: absolute(coreUrl),
    hash: absolute(hashUrl),
  }
}

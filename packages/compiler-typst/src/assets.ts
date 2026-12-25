/// <reference types="vite/client" />
import wasmUrl from "@myriaddreamin/typst-ts-web-compiler/wasm?url"
import type { Bytes } from "@unitex/project-model"

import { compileModule, load } from "./load-module.ts"

/**
 * The fonts that the Typst command line contains. fonts/LICENSES.txt says where
 * they are from. `no-inline`, because the page's policy refuses data: URLs.
 */
const fontUrls = import.meta.glob<string>("../fonts/*.{otf,ttf}", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
})

export interface Assets {
  /** Compiled once. Every worker gets the same one, which takes no time. */
  module: WebAssembly.Module
  fonts: Bytes[]
}

export async function loadAssets(): Promise<Assets> {
  const [module, ...fonts] = await Promise.all([
    load(wasmUrl).then(compileModule),
    ...Object.values(fontUrls).map(async (url) => {
      const response = await load(url)
      return new Uint8Array(await response.arrayBuffer())
    }),
  ])
  return { module, fonts }
}

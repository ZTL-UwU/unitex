/// <reference types="vite/client" />
import wasmUrl from "@myriaddreamin/typst-ts-web-compiler/wasm?url"
import type { Bytes } from "@unitex/project-model"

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
    load(wasmUrl).then(compile),
    ...Object.values(fontUrls).map(async (url) => {
      const response = await load(url)
      return new Uint8Array(await response.arrayBuffer())
    }),
  ])
  return { module, fonts }
}

async function load(url: string): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${response.status} for ${url}`)
  return response
}

/** Streaming is faster, but the server has to send the right content type. */
async function compile(response: Response): Promise<WebAssembly.Module> {
  const type = response.headers.get("content-type")
  return type?.startsWith("application/wasm")
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer())
}

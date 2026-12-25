import type { ProjectPath } from "@unitex/project-model"

const endsIn = (ends: string) => {
  const pattern = new RegExp(`\\.(?:${ends})$`, "i")
  return (path: string) => pattern.test(path)
}

/**
 * Pictures are not drawn, so that they exist is enough. That spares the worker
 * their bytes and Typst their decoding.
 */
export const isPicture = endsIn("png|jpe?g|gif|webp|svgz?|pdf")
export const isTypst = endsIn("typ")
export const isFont = endsIn("ttf|otf|ttc|otc")

/** The files that a function takes. Not all: some take any text. */
export const filesFor: Record<string, (path: ProjectPath) => boolean> = {
  import: isTypst,
  include: isTypst,
  image: isPicture,
  bibliography: endsIn("bib|ya?ml"),
  plugin: endsIn("wasm"),
  json: endsIn("json"),
  csv: endsIn("csv|tsv"),
  yaml: endsIn("ya?ml"),
  toml: endsIn("toml"),
  xml: endsIn("xml|svg|html?"),
  cbor: endsIn("cbor"),
  read: () => true,
}

import { lazyDriver, type AvailableEngine } from "@unitex/workspace"

/**
 * Without Texyon, so nothing here builds LaTeX: see Licensing in
 * docs/ARCHITECTURE.md. Typst gets no packages, because nothing downloads them.
 */
export const engines: readonly AvailableEngine[] = [
  {
    name: "Typst",
    place: "browser",
    driver: lazyDriver({ id: "typst-wasm", language: "typst" }, async () => {
      const { createTypstDriver } = await import("@unitex/compiler-typst")
      return createTypstDriver()
    }),
  },
]

/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * They change at once, when there is a new release of the engine. So do its
 * address in the root `package.json` and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/tex-engine`. */
export const engineVersion = "0.4.0"
/** The hash of its luatex.wasm. */
export const engineHash =
  "d2d2cfed8843f44e4f5a2b6c6815900347d7cc1b11ecde878be6a29f839d418f"
/** The hash of the format of LuaLaTeX, which is not in the package. */
export const formatHash =
  "f06a19581878f25f92dd80df25cbaf1179ac8f7137aa4a931595e1eb1d63213f"
/** The hash of the manifest of the TeX Live files. */
export const texliveVersion =
  "77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d"

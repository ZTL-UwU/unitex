/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * They change at once, when there is a new release of the engine. So do its
 * address in the root `package.json` and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/tex-engine`. */
export const engineVersion = "0.1.0"
/** The hash of its luatex.wasm. */
export const engineHash =
  "b464069ead7e27e25bf002b66daa1a3d1dbf87f7aa52a283b30feaef48136f59"
/** The hash of the format of LuaLaTeX, which is not in the package. */
export const formatHash =
  "27c5797655fe4e08ab73aad1f8c8f2b1b799d98a3b7ecc9e87a0a93be5005a8a"
/** The hash of the manifest of the TeX Live files. */
export const texliveVersion =
  "77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d"

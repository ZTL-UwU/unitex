/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * They change at once, when there is a new release of the engine. So do its
 * address in the root `package.json` and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/tex-engine`. */
export const engineVersion = "0.2.0"
/** The hash of its luatex.wasm. */
export const engineHash =
  "2b6694cf4371d9cc55863de0a7839f3d7d11284ea769e4dde8b14fbdca85c007"
/** The hash of the format of LuaLaTeX, which is not in the package. */
export const formatHash =
  "9bc3c9cfd4615457032c492b5509cc8722c74bf8c1d24e4afb7e44ac7252521b"
/** The hash of the manifest of the TeX Live files. */
export const texliveVersion =
  "77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d"

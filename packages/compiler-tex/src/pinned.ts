/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * They change at once, when there is a new release of the engine. So do its
 * address in the root `package.json` and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/tex-engine`. */
export const engineVersion = "0.3.0"
/** The hash of its luatex.wasm. */
export const engineHash =
  "cd3c24b89e5494e54a0924a7cdb5f619832dd8051ef5f09fff4ceb250e511b0a"
/** The hash of the format of LuaLaTeX, which is not in the package. */
export const formatHash =
  "15eef6b32063ee4841e7e1d8c1fb89b3660bb859696c74897ce49cde83367d10"
/** The hash of the manifest of the TeX Live files. */
export const texliveVersion =
  "77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d"

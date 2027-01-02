/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * They change at once, when there is a new release of the engine. So do its
 * address in the root `package.json` and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/tex-engine`. */
export const engineVersion = "0.5.0"
/** The hash of its luatex.wasm. */
export const engineHash =
  "bddf98c8ccbfb02e5edc01863b3f917e2f8554735d9c3bd1c33627803946883f"
/** The hash of the format of LuaLaTeX, which is not in the package. */
export const formatHash =
  "30d81ffc367e4cf43d520f7b69f727cc5c4afc888fe415837808ce27ebfa5eec"
/** The hash of the manifest of the TeX Live files. */
export const texliveVersion =
  "4d623e84902caa0087d549a54b2584ac737f63ec1b3c4ebbc71ff3205e16a744"

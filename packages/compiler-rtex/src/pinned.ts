/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * All three change at once, when there is a new release of the engine. So do its
 * address in the root `package.json`, the one of its source in
 * `THIRD_PARTY_NOTICES.txt`, and `ahead.json`, which tooling/texlive/ahead.mjs
 * writes. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/rtex-engine`. */
export const engineVersion = "0.0.11-unitex.4"
/** The hash of its host.wasm. */
export const engineHash =
  "a2021d29df5560f7c21e26ba0517e2d0bb346f801bb782c896b0f7815d88b04c"
/** The hash of the manifest of the TeX Live files, which are made for it. */
export const texliveVersion =
  "4d623e84902caa0087d549a54b2584ac737f63ec1b3c4ebbc71ff3205e16a744"

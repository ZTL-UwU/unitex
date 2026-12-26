/**
 * What belongs together: a format can only be loaded by the engine that wrote it.
 * All three change at once, when there is a new release of the engine. So do its
 * address in the root `package.json`, and the one of its source in
 * `THIRD_PARTY_NOTICES.txt`. tooling/manifests.test.ts compares them.
 */

/** The version of `@unitex/rtex-engine`. */
export const engineVersion = "0.0.11-unitex.2"
/** The hash of its host.wasm. */
export const engineHash =
  "d430cdec2b32f21b5e1e1d0ce438cbc060da50db8e18a48d1b46e39a8c92ac1b"
/** The hash of the manifest of the TeX Live files, which are made for it. */
export const texliveVersion =
  "a9a4b3aa3f1807ba0c905cd68ff61432ac73ceb9cbb7d00fedbaa7be4d4c7c80"

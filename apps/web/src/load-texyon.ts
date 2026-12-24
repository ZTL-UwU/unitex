/**
 * The only place allowed to load `@unitex/compiler-texyon`, and only through a
 * dynamic import, so that the AGPL engine is never part of the main bundle.
 * See Licensing in docs/ARCHITECTURE.md. The lint rule `unitex/boundaries`
 * enforces this; everything else uses the types in `@unitex/compiler-api`.
 */
export function loadTexyon() {
  return import("@unitex/compiler-texyon")
}

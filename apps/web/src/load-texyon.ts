/**
 * The only place allowed to load `@unitex/compiler-texyon`, and only through a
 * dynamic import, so that the optional engine is never part of the main bundle.
 * See Licensing in docs/ARCHITECTURE.md. The lint rule `unitex/boundaries`
 * enforces this; everything else uses the types in `@unitex/compiler-api`.
 */
declare const __TEXYON__: boolean
export const loadTexyon = __TEXYON__
  ? () => import("@unitex/compiler-texyon")
  : null

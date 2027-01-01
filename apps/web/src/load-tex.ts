/**
 * The only place allowed to load `@unitex/compiler-tex`, and only through a
 * dynamic import, because its worker contains LuaTeX, which is GPL. See Licensing
 * in docs/ARCHITECTURE.md. The lint rule `unitex/boundaries` enforces this.
 */
declare const __TEX__: boolean
export const loadTex = __TEX__ ? () => import("@unitex/compiler-tex") : null

/**
 * The only place allowed to load `@unitex/compiler-rtex`, and only through a
 * dynamic import, because its worker contains LuaTeX, which is GPL. See Licensing
 * in docs/ARCHITECTURE.md. The lint rule `unitex/boundaries` enforces this.
 */
declare const __RTEX__: boolean
export const loadRtex = __RTEX__ ? () => import("@unitex/compiler-rtex") : null

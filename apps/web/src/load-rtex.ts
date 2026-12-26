/**
 * The only place allowed to load `@unitex/compiler-rtex`, and only through a
 * dynamic import, because its worker contains LuaTeX, which is GPL. See Licensing
 * in docs/ARCHITECTURE.md. The lint rule `unitex/boundaries` enforces this.
 */
export const loadRtex = () => import("@unitex/compiler-rtex")

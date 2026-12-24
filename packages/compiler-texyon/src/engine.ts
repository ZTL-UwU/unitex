import type { TexyonEngine } from "@texyon/wasm"

export type {
  CompileResult,
  Diagnostic as EngineDiagnostic,
} from "@texyon/wasm"

/** The part of Texyon that the session uses. Tests have one that runs in Node. */
export type Engine = Pick<
  TexyonEngine,
  | "compile"
  | "continueTail"
  | "raster"
  | "forwardSearch"
  | "backwardSearch"
  | "commands"
  | "exportPdf"
  | "close"
>

/** The packages that are not in the engine's own pack. */
export interface PackageState {
  index: "none" | "loading" | "ready" | "unreachable"
  /** Files that could not be read although they are in the index. */
  unread: Set<string>
}

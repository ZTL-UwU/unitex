import type { Bytes } from "@unitex/project-model"

/** What the page tells the worker. */
export type ToWorker =
  /** Always first. */
  | { type: "start"; module: WebAssembly.Module }
  | { type: "request"; id: number; method: string; params: unknown }
  | { type: "notify"; method: string; params: unknown }
  /** Null if it cannot be had. */
  | { type: "package"; name: string; archive: Bytes | null }

/** What the worker tells the page. */
export type FromWorker =
  | { type: "answer"; id: number; answer: unknown; memoryBytes: number }
  | { type: "refusal"; id: number; detail: string }
  | { type: "watch"; watching: Watching }
  | { type: "package"; name: string }
  /** The archive is of no use. */
  | { type: "bad-package"; name: string; problem: string }
  | { type: "crash"; detail: string }

/** URIs of files that Tinymist uses from now on, or no longer. */
export interface Watching {
  inserts: string[]
  removes: string[]
}

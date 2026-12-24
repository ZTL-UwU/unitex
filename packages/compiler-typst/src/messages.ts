import type { Diagnostic } from "@unitex/compiler-api"
import type { Bytes, FileChange, ProjectPath } from "@unitex/project-model"

/** What the page asks of the worker, one request at a time. */
export type Request =
  /** Always first. */
  | { type: "start"; module: WebAssembly.Module; fonts: Bytes[] }
  /** More fonts than those of the start and of the project. */
  | { type: "fonts"; fonts: Bytes[] }
  | { type: "packages"; archives: PackageArchive[] }
  | {
      type: "build"
      /** Applied before the build. The files stay for the next one. */
      changes: FileChange[]
      main: ProjectPath
      output: "vector" | "pdf"
      /** Starts the preview again, for a viewer that has nothing. */
      full: boolean
    }

export interface PackageArchive {
  /** Such as `@preview/cetz:0.3.4`. */
  name: string
  data: Bytes
}

export type ArchiveProblem = "damaged" | "too-large"

export interface BuildResult {
  diagnostics: Diagnostic[]
  /** Null if the document has errors. */
  data: Bytes | null
  /** For the log. */
  milliseconds: number
  memoryBytes: number
}

/** What answers each request. */
export interface Replies {
  start: null
  fonts: null
  /** The archives that could not be used. */
  packages: { name: string; problem: ArchiveProblem }[]
  build: BuildResult
}

/** After an error the engine may be damaged. End the worker. */
export type Response =
  | { value: Replies[Request["type"]] }
  | { error: { reason: "crash" | "memory"; detail: string } }

import type {
  CommandInfo,
  CompileEvent,
  CompileRequest,
  CompilerErrorData,
  ExportResult,
  PageBox,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import type {
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import type { AssetUrls } from "./assets.ts"
import type { Beat } from "./heartbeat.ts"

/** What a server lacks that has the files of TeX Live for another engine only. */
export const missingFormat = {
  kind: "toolchain" as const,
  name: "Its LaTeX format",
}

export interface OpenInput {
  files: Map<ProjectPath, FileContent>
  main: ProjectPath
  timeoutMs: number
}

/** `signal` is an address from stop-signal.ts. */
export interface CompileInput {
  request: CompileRequest
  signal: string
}

/** What the page asks of the session's worker, and what it gets back. */
export interface Calls {
  /** Always first. */
  open: { input: OpenInput; output: null }
  /** Sends `event`s until the last one, and then the reply. */
  compile: { input: CompileInput; output: null }
  export: { input: { signal: string }; output: ExportResult }
  prepare: { input: SourceLocation; output: null }
  sourceToPage: { input: SourceLocation; output: PageBox[] }
  pageToSource: { input: PageLocation; output: SourceLocation | null }
  commands: { input: null; output: CommandInfo[] }
}
export type CallName = keyof Calls

export type Request =
  | {
      [Name in CallName]: {
        type: Name
        id: number
        input: Calls[Name]["input"]
      }
    }[CallName]
  | { type: "update"; changes: FileChange[] }
  | { type: "cancel" }

export type Response =
  | { type: "event"; event: CompileEvent }
  | { type: "reply"; id: number; output: Calls[CallName]["output"] }
  | { type: "error"; id: number; error: CompilerErrorData }
  | { type: "beat"; beat: Beat }
  /** Comes with two ports: its files come through one, and the other wants a `Result`. */
  | { type: "program"; name: "BibTeX" | "MakeIndex" }

/** What the session's worker is told before anything else. */
export interface Setup {
  role: "session"
  /** Says "index" and "start" when it is time to read these: see ahead.ts. */
  ahead: MessagePort
  urls: AssetUrls
  /** Where the files of TeX Live are, and which bundle of them. */
  texlive: { url: string; version: string }
  format: string
}

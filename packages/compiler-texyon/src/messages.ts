import type {
  CommandInfo,
  CompileEvent,
  CompileRequest,
  CompilerErrorData,
  ExportResult,
  PageBox,
  PageImage,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import type {
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import type { AssetUrls } from "./assets.ts"

/** What the page asks of the worker, and what it gets back. */
export interface Calls {
  /** Always first. */
  open: {
    input: {
      files: Map<ProjectPath, FileContent>
      main: ProjectPath
      urls: AssetUrls
      bundleUrl: string | null
    }
    output: null
  }
  /** Sends `event`s until the last one, and then the reply. */
  compile: { input: CompileRequest; output: null }
  export: { input: null; output: ExportResult }
  sourceToPage: { input: SourceLocation; output: PageBox[] }
  pageToSource: { input: PageLocation; output: SourceLocation | null }
  commands: { input: null; output: CommandInfo[] }
  drawPages: { input: { pages: number[]; scale: number }; output: PageImage[] }
  prepare: { input: SourceLocation; output: null }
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

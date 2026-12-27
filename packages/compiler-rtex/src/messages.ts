import type {
  CommandInfo,
  Diagnostic,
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
import type { Exceeded, ProcessSpec } from "./engine.ts"
import type { PdfLinks } from "./pdf-links.ts"
import type { Changes } from "./sync.ts"

export interface OpenInput {
  files: Map<ProjectPath, FileContent>
  main: ProjectPath
  timeoutMs: number
}

/** What the page asks of the session's worker, and what it gets back. */
export interface Calls {
  /** Always first. */
  open: { input: OpenInput; output: null }
  /** Sends `event`s until the last one, and then the reply. */
  compile: { input: CompileRequest; output: null }
  export: { input: null; output: ExportResult }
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
  /** The way to a new worker for the full runs, after `stuck`. */
  | { type: "passes"; port: MessagePort }

export type Response =
  | { type: "event"; event: CompileEvent }
  | { type: "reply"; id: number; output: Calls[CallName]["output"] }
  /** Without a call, the worker cannot go on at all. */
  | { type: "error"; id: number | null; error: CompilerErrorData }
  | { type: "beat"; beat: Beat }
  /** The other worker does not get on and has to be replaced. */
  | { type: "stuck" }

/** What a worker is told before anything else. */
export interface Setup {
  role: "session" | "passes"
  /** To the other worker. */
  port: MessagePort
  /** Says "index" and "start" when it is time to read these: see ahead.ts. */
  ahead: MessagePort
  urls: AssetUrls
  /** Where the files of TeX Live are, and which bundle of them. */
  texlive: { url: string; version: string }
  /** The session's folder in the browser's file system, if there is one. */
  folder: string | null
  /** What its files there start with. */
  prefix: string
}

/** From the session's worker to the one with the full runs. */
export type PassRequest =
  /** Always first: the engine, which only one of them has to compile. */
  | { type: "open"; host: WebAssembly.Module; hash: WebAssembly.Module }
  | { type: "start"; id: number; spec: ProcessSpec; changes: Changes }
  /** The core wants the layout, and does not only prepare for it any more. */
  | { type: "go"; id: number; opening: boolean; changes: Changes }
  | { type: "limit"; id: number; ms: number }
  | { type: "kill"; id: number }
  /** Nobody waits for the runs at the moment. */
  | { type: "suspend"; isSuspended: boolean }

export type PassResponse =
  /** The first pages of a run that goes on. `isAll`: it has no others. */
  | {
      type: "opening"
      id: number
      lists: Uint8Array<ArrayBuffer>[]
      isAll: boolean
    }
  /**
   * A run gets on: it has more pages than a second ago, or all of them. BibTeX and
   * MakeIndex come after the last one.
   */
  | { type: "pages"; id: number; isLast: boolean }
  | {
      type: "end"
      id: number
      code: number
      output: string
      exceeded: Exceeded | null
      changes: Changes
      /** The path of its log, if it wrote one. */
      reports: Diagnostic[]
      log: string | null
      /** Of the PDF that it wrote. Null if there is none that can be read. */
      links: PdfLinks | null
    }
  /** How long an engine took to read the preamble. */
  | { type: "preamble"; ms: number }
  | { type: "beat"; beat: Beat }
  | { type: "crash"; detail: string }

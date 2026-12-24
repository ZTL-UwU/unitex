import {
  bytesSchema,
  latexEngineSchema,
  texliveSchema,
  typstVersionSchema,
  type FileChange,
  type ProjectSnapshot,
} from "@unitex/project-model"
import { z } from "zod"

import { diagnosticSchema, missingItemSchema } from "./diagnostics.ts"
import {
  failureSchema,
  revisionSchema,
  type CompileEvent,
  type Failure,
} from "./events.ts"
import {
  pageRangeSchema,
  type PageBox,
  type PageLocation,
  type SourceLocation,
} from "./location.ts"
import type { PageImage } from "./preview.ts"

/**
 * Something the engine builds exactly. `texlive` is null if the release cannot
 * be told, as with MiKTeX. That never matches a project exactly.
 */
export const providedTargetSchema = z.discriminatedUnion("language", [
  z.object({
    language: z.literal("latex"),
    engine: latexEngineSchema,
    texlive: texliveSchema.nullable(),
  }),
  z.object({ language: z.literal("typst"), version: typstVersionSchema }),
])
export type ProvidedTarget = z.infer<typeof providedTargetSchema>

export const engineInfoSchema = z.object({
  /** For people, such as "Texyon". */
  name: z.string().min(1),
  /** The tool's own version, for people. Null if unknown. */
  version: z.string().nullable(),
  /**
   * Differs whenever the same project could come out differently, for a reason
   * that `version` and `provides` do not show, such as an edited manifest. Part
   * of the key of a finished build.
   */
  fingerprint: z.string().optional(),
  /**
   * A project whose target is listed gets an exact result. Any other project
   * in the driver's language gets an approximate one, if it builds at all.
   */
  provides: z.array(providedTargetSchema),
  /** Fast enough after a small edit to compile on every one. */
  incremental: z.boolean(),
  /** What must be installed before `open` can work. Empty if it can. */
  missing: z.array(missingItemSchema),
})
export type EngineInfo = z.infer<typeof engineInfoSchema>

export const buildOptionsSchema = z.strictObject({
  /**
   * Lets the document run commands. Only ever true after this person approved
   * it for this project on this machine. Never taken from project data.
   */
  shellEscape: z.boolean(),
  /** Start without the auxiliary files of earlier sessions. */
  clean: z.boolean(),
  /** For one compile or export. After it, `failed` with `timeout`. */
  timeoutMs: z.int().positive(),
})
export type BuildOptions = z.infer<typeof buildOptionsSchema>

export const compileRequestSchema = z.strictObject({
  revision: revisionSchema,
  /** Pages to finish first. `done` still waits for all of them. */
  viewport: pageRangeSchema.optional(),
  /** Pixels per big point for bitmap pages. */
  scale: z.number().positive().optional(),
  /** The viewer is empty, so the first preview must be complete in itself. */
  fullPreview: z.boolean().optional(),
})
export type CompileRequest = z.infer<typeof compileRequestSchema>

export const exportFormatSchema = z.enum(["pdf"])
export type ExportFormat = z.infer<typeof exportFormatSchema>

export const exportResultSchema = z.object({
  /** The revision of the compile whose files were exported. */
  revision: revisionSchema,
  /** Null if the document has errors that leave nothing to export. */
  data: bytesSchema.nullable(),
  /** Replaces the compile's list, since export can run further passes. */
  diagnostics: z.array(diagnosticSchema),
})
export type ExportResult = z.infer<typeof exportResultSchema>

/** A command the document defines, for completion. */
export const commandInfoSchema = z.object({
  /** Without the backslash. */
  name: z.string().min(1),
  /** How many arguments it takes, counting an optional one. */
  args: z.int().min(0),
  /** Whether the first argument is optional. */
  optionalFirst: z.boolean(),
})
export type CommandInfo = z.infer<typeof commandInfoSchema>

/** One engine. A final build and a preview can each have a session open. */
export interface CompilerDriver {
  /** Such as `texyon`, `typst-wasm` or `latexmk`. */
  readonly id: string
  readonly language: "latex" | "typst"
  /** Never rejects because a tool is absent: see `EngineInfo.missing`. */
  probe(): Promise<EngineInfo>
  /**
   * Starts a session at revision 0. A new requirement needs a new session.
   * Rejects with a `CompilerError` if the engine cannot start.
   *
   * Every engine runs in the project's root folder, so `\input{a/b}` means the
   * same everywhere, whatever folder the main file is in.
   */
  open(project: ProjectSnapshot, options: BuildOptions): Promise<Session>
}

/**
 * One project, open in one engine.
 *
 * At most one `compile` or `export` runs at a time, and the owner sees to that:
 * it waits for the last event, or calls `cancel` and then waits for the last
 * event. Everything else may be called at any time.
 *
 * Promises reject with `CompilerError`. After any reason but `cancelled` and
 * `usage`, only `close` still works.
 */
export interface Session {
  /**
   * Changes files for the next compile. A compile that is already running does
   * not see them. The owner adds 1 to its revision. Deleting a file that the
   * session never got does nothing, as when it was added and deleted in between.
   */
  update(changes: FileChange[]): void

  /**
   * Builds the files as they are at the moment of this call, not when the first
   * event is read. Read events until the last one: see `CompileEvent`.
   */
  compile(request: CompileRequest): AsyncIterable<CompileEvent>

  /**
   * Exports the files of the latest compile, running more passes if the engine
   * needs them. Rejects as `usage` before the first compile, and as `cancelled`
   * after `cancel`.
   */
  export(format: ExportFormat): Promise<ExportResult>

  /**
   * Stops what runs now. Nothing happens if nothing does. An engine that cannot
   * be interrupted finishes its present step first, which can take seconds.
   *
   * The scheduler does this whenever newer text waits and the pages in view are
   * done. So the next compile goes on from what was sent, and need not be full.
   */
  cancel(): void

  /** Stops everything and frees the engine. Safe to call twice. */
  close(): Promise<void>

  /*
   * The rest is missing on sessions that cannot do it. All of it is about the
   * latest preview, whose text may be older than the editor's.
   */

  /** Where a line ended up, best match first. Empty if nowhere. */
  sourceToPage?(location: SourceLocation): Promise<PageBox[]>
  pageToSource?(location: PageLocation): Promise<SourceLocation | null>
  /** Every command the document defines now. */
  commands?(): Promise<CommandInfo[]>
  /**
   * Only with bitmap previews. Draws pages again, after scrolling or zooming. Leaves
   * out pages that no longer exist. `scale` is pixels per big point.
   */
  drawPages?(pages: number[], scale: number): Promise<PageImage[]>
  /**
   * The user will probably type here next, because the caret rests there. The
   * engine can use the time to make the first key as fast as the next ones. It
   * changes no page and sends no event. If a compile runs, or starts meanwhile,
   * that goes first. Resolves when nothing is left to do.
   */
  prepare?(location: SourceLocation): Promise<void>
}

export const optionalSessionMethodSchema = z.enum([
  "sourceToPage",
  "pageToSource",
  "commands",
  "drawPages",
  "prepare",
])
export type OptionalSessionMethod = z.infer<typeof optionalSessionMethodSchema>

/** Why a promise rejected: a `Failure`, or one of two that are harmless. */
export const compilerErrorDataSchema = z.discriminatedUnion("reason", [
  failureSchema,
  /** `cancel` or `close` was called. */
  z.object({ reason: z.literal("cancelled"), detail: z.string() }),
  /** A bug in the caller, such as a second compile during the first. */
  z.object({ reason: z.literal("usage"), detail: z.string() }),
])
export type CompilerErrorData = z.infer<typeof compilerErrorDataSchema>

/** Transports send `data` and make a new error from it on the other side. */
export class CompilerError extends Error {
  override readonly name = "CompilerError"
  readonly data: CompilerErrorData

  constructor(data: CompilerErrorData) {
    super(`${data.reason}: ${data.detail}`)
    this.data = data
  }

  /** Set if the engine failed, in the form a `failed` event has. */
  get failure(): Failure | null {
    const { data } = this
    return data.reason === "cancelled" || data.reason === "usage" ? null : data
  }
}

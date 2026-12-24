import { z } from "zod"

import { diagnosticSchema, missingItemSchema } from "./diagnostics.ts"
import { previewSchema, wirePreviewSchema } from "./preview.ts"

/**
 * Numbers the states of a project within one session.
 *
 * - The session's owner counts, which is the scheduler and not the driver. It
 *   adds 1 whenever it calls `update`.
 * - `compile({ revision })` names the state after every `update` before it.
 *   The driver only repeats the number in the events of that compile.
 * - A result is **late** if its revision is lower than the owner's current one.
 *   A late preview is still shown, because it is closer to the text than the
 *   one on screen. A late result is not final: it is not stored or exported.
 * - Numbers of different sessions have nothing to do with each other. For "the
 *   server has my edits" there is `BuildRequest.document`.
 */
export const revisionSchema = z.int().min(0)
export type Revision = z.infer<typeof revisionSchema>

const detail = z.string()

/**
 * The engine could not judge the document. A document with errors is not a
 * failure: that is `done` with `ok: false`, also if a package is not installed.
 *
 * - `crash`, `timeout`, `memory`: worth one retry in a new session.
 * - `missing`: something must be installed before anything can be built.
 */
const engineFailure = {
  reason: z.enum(["crash", "timeout", "memory"]),
  /** For a log or a bug report. The app writes its own message. */
  detail,
}
const missingFailure = {
  reason: z.literal("missing"),
  detail,
  missing: z.array(missingItemSchema).min(1),
}

export const failureSchema = z.discriminatedUnion("reason", [
  z.object(engineFailure),
  z.object(missingFailure),
])
export type Failure = z.infer<typeof failureSchema>
export type FailureReason = Failure["reason"]

const base = [
  /** What is taking time, for a status line. May come at any point. */
  z.object({
    type: z.literal("progress"),
    stage: z.enum(["queued", "loading", "running"]),
  }),
  /** The next piece of this compile's log. Pieces can end in mid-line. */
  z.object({ type: z.literal("log"), text: z.string() }),
  /** Every diagnostic so far. Replaces the earlier list, also when empty. */
  z.object({
    type: z.literal("diagnostics"),
    items: z.array(diagnosticSchema),
  }),
  /** The session is no longer usable. Close it. */
  z.discriminatedUnion("reason", [
    z.object({
      type: z.literal("failed"),
      revision: revisionSchema,
      ...engineFailure,
    }),
    z.object({
      type: z.literal("failed"),
      revision: revisionSchema,
      ...missingFailure,
    }),
  ]),
  /** Stopped by `cancel` or `close`. Previews sent before still count. */
  z.object({ type: z.literal("cancelled"), revision: revisionSchema }),
  /** The whole document was built. `ok` means without an error diagnostic. */
  z.object({
    type: z.literal("done"),
    revision: revisionSchema,
    ok: z.boolean(),
  }),
] as const

/**
 * What a compile reports, in order:
 *
 * - The last event is `done`, `failed` or `cancelled`, and only the last one.
 * - Before `done` come at least one `diagnostics`, and a `preview` if `ok`.
 *   There can be several of each, such as visible pages first.
 * - Events survive structured clone, and all but bitmaps survive `encodeMessage`.
 */
export const compileEventSchema = z.discriminatedUnion("type", [
  ...base,
  z.object({
    type: z.literal("preview"),
    revision: revisionSchema,
    output: previewSchema,
  }),
])
export type CompileEvent = z.infer<typeof compileEventSchema>

/** The events that can leave the browser. */
export const wireCompileEventSchema = z.discriminatedUnion("type", [
  ...base,
  z.object({
    type: z.literal("preview"),
    revision: revisionSchema,
    output: wirePreviewSchema,
  }),
])
export type WireCompileEvent = z.infer<typeof wireCompileEventSchema>

/** Whether this is a compile's last event. */
export function isLastEvent(event: CompileEvent): boolean {
  return (
    event.type === "done" ||
    event.type === "failed" ||
    event.type === "cancelled"
  )
}

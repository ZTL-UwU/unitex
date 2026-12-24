import { fileChangeSchema, projectSnapshotSchema } from "@unitex/project-model"
import { z } from "zod"

import {
  buildOptionsSchema,
  commandInfoSchema,
  compileRequestSchema,
  compilerErrorDataSchema,
  engineInfoSchema,
  exportFormatSchema,
  exportResultSchema,
  optionalSessionMethodSchema,
} from "./driver.ts"
import { compileEventSchema } from "./events.ts"
import {
  pageBoxSchema,
  pageLocationSchema,
  sourceLocationSchema,
} from "./location.ts"
import { pageImageSchema } from "./preview.ts"

/**
 * A `CompilerDriver` at a distance: the same calls as messages.
 *
 * - Web Worker and Electron IPC: `postMessage` as they are. Both copy
 *   `Uint8Array`. Transfer bitmaps instead of copying them.
 * - WebSocket: `encodeMessage`. Bitmaps cannot be sent. The app's connection to
 *   a unitex server is different: see `BuildRequest`.
 *
 * The client picks `id` and `session`, each new within the connection. Every
 * request with an `id` gets exactly one `reply` or `error`, except `compile`,
 * which gets `event`s until the last one. Messages arrive in the order they
 * were sent, which is what makes `update` before `compile` work.
 *
 * If the connection ends, every session on it is closed on one side, and on the
 * other every open request fails as a `crash`.
 */
const id = z.int().min(0)
const session = z.int().min(0)

/** The receiver checks these: in Electron they come from a web page. */
export const sessionRequestSchema = z.discriminatedUnion("type", [
  /** `driver` picks from the receiver's own list. It is never a command. */
  z.strictObject({ type: z.literal("probe"), id, driver: z.string() }),
  z.strictObject({
    type: z.literal("open"),
    id,
    session,
    driver: z.string(),
    project: projectSnapshotSchema,
    options: buildOptionsSchema,
  }),
  z.strictObject({
    type: z.literal("update"),
    session,
    changes: z.array(fileChangeSchema),
  }),
  z.strictObject({
    type: z.literal("compile"),
    id,
    session,
    request: compileRequestSchema,
  }),
  z.strictObject({
    type: z.literal("export"),
    id,
    session,
    format: exportFormatSchema,
  }),
  z.strictObject({ type: z.literal("cancel"), session }),
  z.strictObject({ type: z.literal("close"), id, session }),
  z.strictObject({
    type: z.literal("sourceToPage"),
    id,
    session,
    location: sourceLocationSchema,
  }),
  z.strictObject({
    type: z.literal("pageToSource"),
    id,
    session,
    location: pageLocationSchema,
  }),
  z.strictObject({ type: z.literal("commands"), id, session }),
  z.strictObject({
    type: z.literal("drawPages"),
    id,
    session,
    pages: z.array(z.int().min(0)),
    scale: z.number().positive(),
  }),
  z.strictObject({
    type: z.literal("prepare"),
    id,
    session,
    location: sourceLocationSchema,
  }),
])
export type SessionRequest = z.infer<typeof sessionRequestSchema>

const reply = <Method extends string, Value extends z.ZodType>(
  method: Method,
  value: Value
) =>
  z.object({ type: z.literal("reply"), id, method: z.literal(method), value })

export const sessionResponseSchema = z.discriminatedUnion("type", [
  z.discriminatedUnion("method", [
    reply("probe", engineInfoSchema),
    /** The optional methods this session has. */
    reply("open", z.array(optionalSessionMethodSchema)),
    reply("export", exportResultSchema),
    reply("close", z.null()),
    reply("sourceToPage", z.array(pageBoxSchema)),
    reply("pageToSource", sourceLocationSchema.nullable()),
    reply("commands", z.array(commandInfoSchema)),
    reply("drawPages", z.array(pageImageSchema)),
    reply("prepare", z.null()),
  ]),
  /** `id` is the compile's. */
  z.object({ type: z.literal("event"), id, event: compileEventSchema }),
  /** The promise with this ID rejected with a `CompilerError`. */
  z.object({ type: z.literal("error"), id, error: compilerErrorDataSchema }),
])
export type SessionResponse = z.infer<typeof sessionResponseSchema>

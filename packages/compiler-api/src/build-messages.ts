import { bytesSchema, projectIdSchema } from "@unitex/project-model"
import { z } from "zod"

import { revisionSchema, wireCompileEventSchema } from "./events.ts"

/**
 * Builds on a unitex server, over a WebSocket, each message packed with
 * `encodeMessage`. The route is under the API version both sides agreed on.
 *
 * No files are sent, because the server has the document. Nor are the main file
 * and the engine, which it reads from there too. Unknown keys are refused, so
 * a client cannot ask for shell escape or bring a toolchain.
 */
const id = z.int().min(0)

export const buildRequestSchema = z.strictObject({
  type: z.literal("build"),
  /** Picked by the client, new within the connection. */
  id,
  project: projectIdSchema,
  /**
   * The client's document at this moment: `Y.encodeSnapshot(Y.snapshot(doc))`.
   * That is the state vector plus the set of deletions. The state vector alone
   * would not do, because deleting text does not change it.
   *
   * The server builds as soon as its document contains all of this. It then
   * takes a snapshot, which can also contain newer edits of others.
   */
  document: bytesSchema,
  /** The client's own count. The server only repeats it in events. */
  revision: revisionSchema,
  /** Ignore a finished build of the same content. */
  rebuild: z.boolean(),
  /** Discard the LaTeX auxiliary files first. Includes `rebuild`. */
  clean: z.boolean(),
})
export type BuildRequest = z.infer<typeof buildRequestSchema>

export const buildClientMessageSchema = z.discriminatedUnion("type", [
  buildRequestSchema,
  /** Answered by the build's last event. */
  z.strictObject({ type: z.literal("cancel"), id }),
])
export type BuildClientMessage = z.infer<typeof buildClientMessageSchema>

export const buildServerMessageSchema = z.discriminatedUnion("type", [
  /**
   * The events of one build, as from `Session.compile`. While it waits, the
   * stage is `queued`. A newer request for the same project from the same
   * connection replaces a waiting one, which ends as `cancelled`.
   */
  z.object({ type: z.literal("event"), id, event: wireCompileEventSchema }),
  /**
   * The build never started. Takes the place of every event.
   *
   * - `forbidden`: no such project, or no right to build it.
   * - `unavailable`: this server has no worker, or not this engine or version.
   * - `not-synced`: the client's edits did not arrive in time.
   * - `invalid`: the project cannot be built, such as without its main file.
   * - `busy`: too many builds.
   */
  z.object({
    type: z.literal("refused"),
    id,
    reason: z.enum([
      "forbidden",
      "unavailable",
      "not-synced",
      "invalid",
      "busy",
    ]),
  }),
])
export type BuildServerMessage = z.infer<typeof buildServerMessageSchema>

import { bytesSchema, projectIdSchema } from "@unitex/project-model"
import {
  MAX_DOCUMENT_BYTES,
  MAX_FILE_BYTES,
  signInProviderSchema,
} from "@unitex/server-api"
import { z } from "zod"

import { projectKeySchema, serverIdSchema } from "./project-key.ts"

/**
 * The messages about servers, which `messages.ts` includes. The page has no way
 * to a network. It names a server that the person added, and what it wants of
 * that. The address and the cookies stay in the main process.
 */

/** As much as the API takes, and a little for what is around it. */
export const maxBody = MAX_FILE_BYTES
export const maxSocketMessage = MAX_DOCUMENT_BYTES + 1024 * 1024

/**
 * A message carries all of the buffer behind an array, also if the array shows
 * only a few bytes of it. So the limit is for that.
 */
const bytesUpTo = (max: number) =>
  bytesSchema.refine(({ buffer }) => buffer.byteLength <= max)

const server = serverIdSchema
const serverSchema = z.object({
  id: serverIdSchema,
  /** Such as `https://unitex.example`. Checked, so it is safe to show. */
  origin: z.string(),
})
export type AddedServer = z.output<typeof serverSchema>

/** Why there is no answer. `WhyUnreachable` of the workspace has the rest. */
const noAnswerSchema = z.enum(["unreachable", "certificate", "moved"])
export type NoAnswerReason = z.output<typeof noAnswerSchema>

const notAddedSchema = z.enum([
  ...["address", "insecure", "unreachable", "certificate", "moved"],
  ...["not-unitex", "app-outdated", "server-outdated"],
  ...["too-many", "failed"],
] as const)

/** The number of a connection, which the page chooses. */
const socket = z.int().nonnegative()

export const serverRequests = {
  getServers: { input: z.undefined(), output: z.array(serverSchema) },
  /** Asks the person first. Null if they do not want it. */
  addServer: {
    input: z.string().max(2000),
    output: z.union([
      z.null(),
      z.object({ server: serverSchema }),
      z.object({
        problem: notAddedSchema,
        /** With `moved`: where to. */
        to: z.string().max(300).optional(),
      }),
    ]),
  },
  /** Signs out there, and deletes everything that the main process has of it. */
  removeServer: { input: server, output: z.undefined() },
  /** A request of the API: see `matchRoute` of `@unitex/server-api`. */
  askServer: {
    input: z.strictObject({
      server,
      method: z.string().max(10),
      path: z.string().max(1000),
      body: z.union([z.string().max(maxBody), bytesUpTo(maxBody)]).optional(),
    }),
    output: z.union([
      z.object({ status: z.int(), body: bytesSchema }),
      z.object({ problem: noAnswerSchema }),
    ]),
  },
  /**
   * Signs in with the server's provider, in the person's own browser. It takes
   * until they are done there, or until `cancelSignIn`.
   */
  signInWithBrowser: {
    input: z.strictObject({
      server,
      provider: signInProviderSchema,
      invitation: z.string().max(100).optional(),
      setupCode: z.string().max(100).optional(),
    }),
    output: z.union([
      /** With the provider's reason if it was refused. */
      z.object({ error: z.string().max(200).nullable() }),
      z.object({ isCancelled: z.literal(true) }),
      /** The server did not even begin. */
      z.object({
        refused: z.object({
          status: z.int(),
          code: z.string(),
          message: z.string(),
        }),
      }),
      z.object({ problem: noAnswerSchema }),
    ]),
  },
  cancelSignIn: { input: z.undefined(), output: z.undefined() },
  /** Edits a project together. `socketSaid` brings what comes back. */
  openSocket: {
    input: z.strictObject({ socket, server, project: projectIdSchema }),
    output: z.undefined(),
  },
  sendToSocket: {
    input: z.strictObject({ socket, data: bytesUpTo(maxSocketMessage) }),
    output: z.undefined(),
  },
  closeSocket: { input: socket, output: z.undefined() },
  /**
   * The page has nothing of a project of a server any more, or of any project
   * there. So what the person chose for it on this computer goes too. The files
   * in its folder stay.
   */
  forgetServerProjects: {
    input: z.union([projectKeySchema, z.strictObject({ server })]),
    output: z.undefined(),
  },
}

export const socketSaidSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("open"), socket }),
  z.object({ is: z.literal("message"), socket, data: bytesSchema }),
  z.object({ is: z.literal("closed"), socket, code: z.int() }),
])
export type SocketSaid = z.output<typeof socketSaidSchema>

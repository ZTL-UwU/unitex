import type { ProjectId } from "@unitex/project-model"

import { API_PREFIX } from "./routes.ts"

/**
 * Where a WebSocket gets a project's documents and sends edits to them. It
 * speaks the protocol of `@hocuspocus/provider`, and the `name` to give that is
 * the document's, such as `SOURCE_DOCUMENT`.
 *
 * - **An edit is safe** once the server acknowledged it, which the provider
 *   counts in `unsyncedChanges`. With 0, everything is stored, also what was
 *   typed offline. If the connection ends before, the provider sends it again.
 *   It counts right only under two conditions:
 *   - Don't use its `forceSync`, which starts to count anew while answers to
 *     earlier edits may still be on their way.
 *   - Don't let it queue messages. It would send those that it could not send
 *     before once it is connected again, after it started to count anew. The
 *     answers to them would then count for later edits. Nothing is lost
 *     without the queue, because the server always asks for what it does not
 *     have. Give the provider a `HocuspocusProviderWebsocket` with a `send`
 *     that does nothing unless `webSocket.readyState` is `WebSocket.OPEN`.
 * - **The role** arrives as the provider's `authorizedScope`, and again as
 *   `authenticated` when it changes. Edits of people who may only read are
 *   ignored and never acknowledged.
 * - **Who is there** goes through the provider's awareness. What a client says
 *   about its `user` is replaced by what the server knows.
 * - **The end:** the server always accepts the connection, and closes it with
 *   one of `closeCodes`, because a browser does not tell why it was refused.
 */
export const syncPath = (project: ProjectId) =>
  `${API_PREFIX}/projects/${project}/sync`

/** The project itself. Comments will be a second document. */
export const SOURCE_DOCUMENT = "source"

/**
 * A message of the provider's kind `stateless`: the project has another name, or
 * this person another role. `getProject` says which.
 */
export const PROJECT_CHANGED = "project-changed"

/** The largest document, with its history, and so the largest edit. */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024

/** Why the server ended a connection. Trying again only helps where it says. */
export const closeCodes = {
  /**
   * The session ended or expired. Changing the password also gives the browser
   * that did it a new session, so ask `getSession` before showing the sign-in.
   */
  "signed-out": 4401,
  /** No access, or no longer. Also if there is no such project. */
  "no-access": 4403,
  /** Someone deleted the project while it was open. */
  "project-deleted": 4410,
  /** The server could not make sense of what this client sent. */
  refused: 4400,
  /**
   * The document, or one edit, is over `MAX_DOCUMENT_BYTES` or takes too much
   * memory or time. Deleting something still works, and makes room within
   * about a minute.
   */
  "too-large": 1009,
  /**
   * This account or project has too many connections, or the account sent far
   * too much. Try again later.
   */
  "too-many": 4429,
  /** The server stops or cannot save now. Try again soon. */
  "try-again": 4503,
} as const

export type CloseReason = keyof typeof closeCodes

/** What a close code means. Lost connections have codes that are not ours. */
export function closeReasonOf(code: number): CloseReason {
  const found = Object.entries(closeCodes).find(([, value]) => value === code)
  return (found?.[0] as CloseReason | undefined) ?? "try-again"
}

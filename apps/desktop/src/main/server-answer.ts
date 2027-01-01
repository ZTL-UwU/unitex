import type { Bytes } from "@unitex/project-model"

import type { ServerId } from "../project-key.ts"
import type { NoAnswerReason } from "../servers.ts"

/** What `server-net.ts` does, for those that need nothing of Electron. */

export class NoAnswer extends Error {
  readonly reason: NoAnswerReason
  /** With `moved`: where to. */
  readonly to: string | undefined

  constructor(reason: NoAnswerReason, detail: string, to?: string) {
    super(detail)
    this.reason = reason
    this.to = to
  }
}

export interface NetAnswer {
  status: number
  body: Bytes
  /** Of a redirect, which only comes back if `redirect` was asked for. */
  location?: string
}

export interface NetRequest {
  method: string
  /** Begins with the server's origin. */
  url: string
  body?: string | Bytes
  signal?: AbortSignal
  /** The answer is a file. Otherwise it is short, and has to come soon. */
  isFile?: boolean
  isHistory?: boolean
  /** Answers with a redirect. Otherwise it counts as no answer. */
  redirect?: "answer"
  /** How long to wait for the beginning of an answer, if not a minute. */
  answerMs?: number
}

/** Null for a server that the person has not added yet. */
export type Ask = (
  server: ServerId | null,
  request: NetRequest
) => Promise<NetAnswer>

export interface NetSocket {
  send(data: Bytes): void
  close(): void
}

/** `closed` comes once and last. */
export type OpenSocket = (
  server: ServerId,
  /** With `http:` or `https:`, like that of a request. */
  url: string,
  on: {
    open(): void
    message(data: Bytes): void
    closed(code: number): void
  }
) => NetSocket

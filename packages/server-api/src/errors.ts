import { z } from "zod"

/** Why a request failed, with the status it is sent with. */
export const errorStatus = {
  "invalid-request": 400,
  /** The bytes of an upload are not those that its address names. */
  "hash-mismatch": 400,
  "signed-out": 401,
  "wrong-credentials": 401,
  /** The role does not allow it. */
  forbidden: 403,
  /** The request comes from a page of another site. */
  "wrong-origin": 403,
  /** Only people with an invitation can create an account here. */
  "invitation-needed": 403,
  /** The first account needs the code that the server wrote to its log. */
  "setup-code-wrong": 403,
  /** Also for a project that exists but that the account has no access to. */
  "not-found": 404,
  /** The invitation was used, revoked or has expired, or never existed. */
  "invitation-invalid": 404,
  "email-taken": 409,
  /** A project needs an owner, and this would leave it without one. */
  "last-owner": 409,
  /** The project has content, so nobody can give it its first any more. */
  "already-filled": 409,
  "too-large": 413,
  "too-many-requests": 429,
  internal: 500,
  /** The disk is full, for example. What does not need files still works. */
  "storage-unavailable": 503,
  /** The sign-in provider cannot be reached now. Passwords still work. */
  "provider-unavailable": 503,
} as const

export type ErrorCode = keyof typeof errorStatus

export const errorAnswerSchema = z.object({
  error: z.object({
    /** Newer servers may send codes that this app does not know. */
    code: z.string(),
    /** For developers. Screens choose their own words by the code. */
    message: z.string(),
  }),
})
export type ErrorAnswer = z.infer<typeof errorAnswerSchema>

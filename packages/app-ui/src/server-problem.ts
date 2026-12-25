import { ApiError } from "@unitex/server-api"

import type { Text } from "./text.ts"

const codeOf = (error: unknown): keyof Text["serverProblem"] | (string & {}) =>
  // `fetch` rejects with a `TypeError` if there is no answer.
  error instanceof ApiError
    ? error.code
    : error instanceof TypeError
      ? "offline"
      : "internal"

/** Why the server did not do something, and what helps. */
export function whyRefused(error: unknown, text: Text): string {
  const { serverProblem } = text
  return find(serverProblem, codeOf(error)) ?? serverProblem.internal
}

/** The code comes from outside, so it can be anything, such as "toString". */
const find = (known: Record<string, string>, code: string) =>
  Object.hasOwn(known, code) ? known[code] : undefined

/**
 * Why signing in through the provider failed, from the code in the address.
 * Anyone can make a link with one, so only our own words are ever shown.
 */
export const whyProviderFailed = (
  provider: string,
  code: string,
  text: Text
): string =>
  find(text.providerProblem(provider), code) ??
  find(text.serverProblem, code) ??
  text.providerFailed(provider)

/** Why a form was refused, at a field if it is about one. */
export interface FormProblem {
  field?: string
  message: string
}

const fields: Record<string, string> = {
  "wrong-credentials": "password",
  "email-taken": "email",
  "setup-code-wrong": "setupCode",
}

export function whyFormRefused(error: unknown, text: Text): FormProblem {
  return { field: fields[codeOf(error)], message: whyRefused(error, text) }
}

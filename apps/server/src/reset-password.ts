import { randomBytes } from "node:crypto"

import type { Auth } from "./accounts.ts"

/**
 * Gives an account a new password and signs it out everywhere. For whoever runs
 * the server, since there is no mail to send a link with. Returns null if no
 * account with a password has this address.
 */
export async function resetPassword(
  auth: Auth,
  email: string
): Promise<string | null> {
  const { internalAdapter, password } = await auth.$context
  const found = await internalAdapter.findUserByEmail(email.toLowerCase(), {
    includeAccounts: true,
  })
  if (!found?.accounts.some((account) => account.providerId === "credential")) {
    return null
  }
  const next = randomBytes(15).toString("base64url")
  // In this order: `signIn` looks for a new password after it has made a
  // session, so either it sees this one, or its session is there to delete.
  await internalAdapter.updatePassword(found.user.id, await password.hash(next))
  await internalAdapter.deleteUserSessions(found.user.id)
  return next
}

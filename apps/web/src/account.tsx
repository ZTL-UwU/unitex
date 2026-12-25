import {
  AccountDialog,
  AccountMenu,
  useDialog,
  useText,
  whyFormRefused,
} from "@unitex/app-ui"
import { useServerInvitations } from "@unitex/workspace/server"
import { useNavigate } from "@tanstack/react-router"

import { server, useServer } from "./server.ts"
import { useSignOut } from "./sign-out.tsx"

/**
 * Who is signed in, for the top bar. It is the first thing at the end of the
 * bar, so that it moves nothing when it comes.
 */
export function useAccount({
  onProblem,
}: {
  onProblem: (why: string) => void
}) {
  const text = useText()
  const navigate = useNavigate()
  const state = useServer()
  const settings = useDialog<true>()
  const invitations = useServerInvitations(server.client)

  const { signOut, dialog: signOutDialog } = useSignOut({
    // Whoever signs out has been asked about edits that would be lost.
    onSignedOut: () => navigate({ to: "/", ignoreBlocker: true }),
    onProblem,
  })

  const { account } = state
  // The list of projects has a button to sign in.
  if (!account) return { menu: null, dialogs: null }
  const oidc = state.status === "ready" ? state.options.oidc : null
  return {
    menu: (
      <AccountMenu
        account={account}
        onAccount={() => settings.show(true)}
        onInvite={account.isAdmin ? () => void invitations.show() : undefined}
        onSignOut={() => signOut(account)}
      />
    ),
    dialogs: (
      <>
        <AccountDialog
          open={settings.open}
          account={account}
          providerName={oidc ?? undefined}
          onChangePassword={async ({ current = "", next = "" }) => {
            try {
              await server.client.changePassword({ body: { current, next } })
              return null
            } catch (error) {
              const problem = whyFormRefused(error, text)
              return problem.field === "password"
                ? { field: "current", message: text.currentPasswordWrong }
                : problem
            }
          }}
          onClose={settings.close}
        />
        {invitations.dialog}
        {signOutDialog}
      </>
    ),
  }
}

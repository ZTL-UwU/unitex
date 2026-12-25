import {
  AccountDialog,
  AccountMenu,
  useDialog,
  useText,
  whyFormRefused,
  whyRefused,
} from "@unitex/app-ui"
import { useServerInvitations } from "@unitex/workspace/server"
import { useNavigate } from "@tanstack/react-router"

import { server, useServer } from "./server.ts"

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

  if (state.status !== "ready") return { menu: null, dialogs: null }
  const { account, options } = state
  // The list of projects has a button to sign in.
  if (!account) return { menu: null, dialogs: null }

  const signOut = async () => {
    try {
      await server.client.signOut()
      await server.accountChanged()
      await navigate({ to: "/" })
    } catch (error) {
      onProblem(whyRefused(error, text))
    }
  }
  return {
    menu: (
      <AccountMenu
        account={account}
        onAccount={() => settings.show(true)}
        onInvite={account.isAdmin ? () => void invitations.show() : undefined}
        onSignOut={() => void signOut()}
      />
    ),
    dialogs: (
      <>
        <AccountDialog
          open={settings.open}
          account={account}
          providerName={options.oidc ?? undefined}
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
      </>
    ),
  }
}

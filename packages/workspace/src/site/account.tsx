import {
  AccountDialog,
  AccountMenu,
  useDialog,
  useText,
  whyFormRefused,
} from "@unitex/app-ui"
import type { Account } from "@unitex/server-api"

import { useServerInvitations } from "../server/use-server-invitations.tsx"
import { useSignOut } from "./sign-out.tsx"
import { home, useGo, useSite, type Site } from "./site.tsx"

/** What someone can do with an account, on any server, with the dialogs. */
export function useAccountActions({
  onSignedOut,
  onProblem,
}: {
  /** Before this page hears of it, so that it can leave. */
  onSignedOut?: () => Promise<void>
  onProblem: (why: string) => void
}) {
  const text = useText()
  const settings = useDialog<{ site: Site; account: Account }>()
  const invitations = useServerInvitations()
  const { signOut, dialog } = useSignOut({ onSignedOut, onProblem })
  const { site, account } = settings.about ?? {}
  const state = site?.connection.getState()
  const { google, oidc } = state?.status === "ready" ? state.options : {}
  return {
    showAccount: (site: Site, account: Account) =>
      settings.show({ site, account }),
    /** Only for administrators. */
    invite: ({ connection }: Site) => void invitations.show(connection),
    signOut,
    dialogs: (
      <>
        {site && account && (
          <AccountDialog
            open={settings.open}
            account={account}
            providerName={
              google
                ? oidc
                  ? text.googleOr(oidc)
                  : "Google"
                : (oidc ?? undefined)
            }
            onChangePassword={async ({ current = "", next = "" }) => {
              try {
                const { client } = site.connection
                await client.changePassword({ body: { current, next } })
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
        )}
        {invitations.dialog}
        {dialog}
      </>
    ),
  }
}

/**
 * Who is signed in, for the top bar. It is the first thing at the end of the
 * bar, so that it moves nothing when it comes.
 */
export function useAccount(
  site: Site,
  { onProblem }: { onProblem: (why: string) => void }
) {
  const go = useGo()
  const { account } = useSite(site)
  const { showAccount, invite, signOut, dialogs } = useAccountActions({
    // They were asked already if something would get lost.
    onSignedOut: () => go(home, { ignoreBlocker: true }),
    onProblem,
  })
  // The list of projects has a button to sign in.
  if (!account) return { menu: null, dialogs: null }
  return {
    menu: (
      <AccountMenu
        account={account}
        onAccount={() => showAccount(site, account)}
        onInvite={account.isAdmin ? () => invite(site) : undefined}
        onSignOut={() => signOut(site, account)}
      />
    ),
    dialogs,
  }
}

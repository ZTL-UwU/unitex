import { CannotOpen, InBrowserDialog, OpeningProject } from "@unitex/app-ui"
import { useStore } from "@unitex/workspace"
import type { ShellMenu } from "@unitex/workspace/shell"
import {
  InvitationPage as SharedInvitationPage,
  readSignInSearch,
  SignInPage as SharedSignInPage,
  SignUpPage as SharedSignUpPage,
} from "@unitex/workspace/site"
import { useNavigate, useParams, useSearch } from "@tanstack/react-router"
import type { ReactNode } from "react"

import { useComputerSettings } from "./computer-settings.tsx"
import { desktop } from "./desktop.ts"
import { useDesktopMenu } from "./menu.ts"
import {
  inBrowser,
  invitationTokens,
  servers,
  type DesktopSite,
} from "./servers.ts"

/** Finds the server that the address names. */
export function WithSite({
  children,
}: {
  children: (site: DesktopSite) => ReactNode
}) {
  const { server } = useParams({ strict: false })
  const navigate = useNavigate()
  const { sites } = useStore(servers)
  // The main process answers at once.
  if (!sites) return <OpeningProject />
  const site = sites.find(({ id }) => id === server)
  if (site) return children(site)
  return (
    <CannotOpen
      problem="address"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}

function WithMenu({ children }: { children: (menu: ShellMenu) => ReactNode }) {
  const settings = useComputerSettings()
  const menu = useDesktopMenu(settings.show)
  return (
    <>
      {children(menu)}
      {settings.dialog()}
    </>
  )
}

export function SignInPage() {
  const search = readSignInSearch(useSearch({ strict: false }))
  return (
    <WithSite>
      {(site) => (
        <WithMenu key={site.id}>
          {(menu) => <SharedSignInPage {...search} site={site} menu={menu} />}
        </WithMenu>
      )}
    </WithSite>
  )
}

export function SignUpPage() {
  const search = readSignInSearch(useSearch({ strict: false }))
  return (
    <WithSite>
      {(site) => (
        <WithMenu key={site.id}>
          {(menu) => <SharedSignUpPage {...search} site={site} menu={menu} />}
        </WithMenu>
      )}
    </WithSite>
  )
}

export const InvitationPage = () => (
  <WithSite>
    {(site) => (
      <WithMenu key={site.id}>
        {(menu) => (
          <SharedInvitationPage
            site={site}
            menu={menu}
            token={invitationTokens.get(site.id) ?? ""}
          />
        )}
      </WithMenu>
    )}
  </WithSite>
)

/** Above every page, because signing in can begin on several. */
export function InBrowser() {
  const { server } = useStore(inBrowser)
  return (
    <InBrowserDialog
      open={server !== null}
      server={server ?? ""}
      onCancel={() => void desktop.cancelSignIn().catch(console.error)}
    />
  )
}

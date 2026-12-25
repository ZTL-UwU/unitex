import { PageProblem, useText } from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import type { Account } from "@unitex/server-api"
import { useState, type ReactNode } from "react"

import type { ServerHome } from "../server/server-document.ts"
import type { ShellMenu } from "../shell/shell-menu.tsx"
import { ServerPage } from "./server-page.tsx"
import { GoTo, home, useGo, useSite, type Site } from "./site.tsx"

/**
 * Asks people to sign in before they see a project of a server. The window of
 * the project itself is too large to be part of this.
 */
export function ServerProjectPage({
  site,
  menu,
  id,
  children,
}: {
  site: Site
  menu: ShellMenu
  /** Left out if the address has none. */
  id: ProjectId | undefined
  /** `OpenedProject`. Its key has to have the account in it. */
  children: (home: ServerHome) => ReactNode
}) {
  // Also while the server cannot be reached: their copies are on this device.
  const { account } = useSite(site)
  return account && id ? (
    // Another account may see another project here, or none.
    <SignedIn key={account.id} site={site} account={account}>
      {children}
    </SignedIn>
  ) : (
    <SignedOut site={site} menu={menu} id={id} />
  )
}

function SignedIn({
  site,
  account,
  children,
}: {
  site: Site
  account: Account
  children: (home: ServerHome) => ReactNode
}) {
  const [home] = useState(() => site.copies.homeOf(account))
  return children(home)
}

function SignedOut({
  site,
  menu,
  id,
}: {
  site: Site
  menu: ShellMenu
  id: ProjectId | undefined
}) {
  const text = useText()
  const go = useGo()
  return (
    <ServerPage site={site} menu={menu} title={text.openProject}>
      {({ account }) =>
        account ? (
          <PageProblem
            title={text.serverProjectNotFound}
            detail={text.serverProjectNotFoundDetail(account.email)}
            onAllProjects={() => void go(home)}
          />
        ) : (
          <GoTo address={site.pages.signIn({ project: id })} />
        )
      }
    </ServerPage>
  )
}

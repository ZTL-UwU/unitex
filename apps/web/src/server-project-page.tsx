import { PageProblem, useText } from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import type { Account } from "@unitex/server-api"
import { OpenedProject } from "@unitex/workspace/opened-project"
import { useShellMenu } from "@unitex/workspace/shell"
import { createLazyRoute, Navigate, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"

import { useAccount } from "./account.tsx"
import { engines } from "./engines.ts"
import { copies, useServer } from "./server.ts"
import { ServerPage } from "./server-page.tsx"
import { askToKeep } from "./storage.ts"

export const Route = createLazyRoute("/server/projects/$id")({
  component: ServerProjectPage,
})

function ServerProjectPage() {
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  // Also while the server cannot be reached: their copies are on this device.
  const { account } = useServer()
  // Another account may see another project here, or none.
  return account && id ? (
    <SignedIn key={`${account.id} ${id}`} id={id} account={account} />
  ) : (
    <SignedOut id={id} />
  )
}

function SignedOut({ id }: { id?: ProjectId }) {
  const text = useText()
  const navigate = useNavigate()
  return (
    <ServerPage title={text.openProject}>
      {({ account }) =>
        account ? (
          <PageProblem
            title={text.serverProjectNotFound}
            detail={text.serverProjectNotFoundDetail(account.email)}
            onAllProjects={() => void navigate({ to: "/" })}
          />
        ) : (
          // The window of the project may just have begun to ask before anyone
          // leaves it, because its copy went with the account. It is gone now,
          // and its question with it.
          <Navigate
            to="/sign-in"
            search={{ project: id }}
            replace
            ignoreBlocker
          />
        )
      }
    </ServerPage>
  )
}

function SignedIn({ id, account }: { id: ProjectId; account: Account }) {
  const text = useText()
  const [home] = useState(() => copies.homeOf(account))
  const [problem, setProblem] = useState<string | null>(null)
  const shellMenu = useShellMenu(__APP_VERSION__)
  const { menu, dialogs } = useAccount({ onProblem: setProblem })
  useEffect(askToKeep, [])
  return (
    <>
      <OpenedProject
        home={home}
        id={id}
        engines={engines}
        menu={shellMenu}
        accountMenu={menu}
        report={
          problem === null
            ? null
            : { title: text.somethingFailed, detail: problem }
        }
        onCloseReport={() => setProblem(null)}
      />
      {dialogs}
    </>
  )
}

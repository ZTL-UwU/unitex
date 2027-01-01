import { useText } from "@unitex/app-ui"
import { typstPackagesUrl } from "@unitex/compiler-typst/policy"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import { OpenedProject } from "@unitex/workspace/opened-project"
import type { ServerHome } from "@unitex/workspace/server"
import { useShellMenu, type ShellMenu } from "@unitex/workspace/shell"
import { ServerProjectPage, useAccount } from "@unitex/workspace/site"
import { createLazyRoute } from "@tanstack/react-router"
import { useEffect, useState } from "react"

import { engines } from "./engines.ts"
import { server } from "./server.ts"
import { askToKeep } from "./storage.ts"

export const Route = createLazyRoute("/server/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  const menu = useShellMenu(__APP_VERSION__)
  return (
    <ServerProjectPage key={id} site={server} menu={menu} id={id}>
      {(home) => <Opened home={home} id={id!} menu={menu} />}
    </ServerProjectPage>
  )
}

function Opened({
  home,
  id,
  menu,
}: {
  home: ServerHome
  id: ProjectId
  menu: ShellMenu
}) {
  const text = useText()
  const [problem, setProblem] = useState<string | null>(null)
  const account = useAccount(server, { onProblem: setProblem })
  useEffect(askToKeep, [])
  return (
    <>
      <OpenedProject
        home={home}
        id={id}
        engines={engines}
        typstPackagesUrl={typstPackagesUrl}
        menu={menu}
        accountMenu={account.menu}
        report={
          problem === null
            ? null
            : { title: text.somethingFailed, detail: problem }
        }
        onCloseReport={() => setProblem(null)}
      />
      {account.dialogs}
    </>
  )
}

import { CannotOpen, OpeningProject, useText } from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import type { ProjectStorage } from "@unitex/project-model"
import { useStore } from "@unitex/workspace"
import { OpenedProject } from "@unitex/workspace/opened-project"
import type { ServerHome } from "@unitex/workspace/server"
import { ServerProjectPage, useAccount } from "@unitex/workspace/site"
import { createLazyRoute, useNavigate } from "@tanstack/react-router"
import { useCallback, useEffect, useMemo, useState } from "react"

import type { Choices, Compilers } from "../messages.ts"
import { keyOf, type ProjectKey } from "../project-key.ts"
import { useComputerSettings, useRefusedLink } from "./computer-settings.tsx"
import { desktop } from "./desktop.ts"
import { enginesFor } from "./engines.ts"
import { useDesktopMenu } from "./menu.ts"
import { WithSite } from "./server-pages.tsx"
import { servers, type DesktopSite } from "./servers.ts"
import { storage } from "./storage.ts"
import { connectTexlab } from "./texlab.ts"
import { useComputer } from "./use-computer.tsx"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})
export const ServerRoute = createLazyRoute("/servers/$server/projects/$id")({
  component: () => <WithSite>{(site) => <OnServer site={site} />}</WithSite>,
})

function ProjectPage() {
  const navigate = useNavigate()
  const text = useText()
  const { sites } = useStore(servers)
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  return id ? (
    <ProjectHere
      key={id}
      id={id}
      projectKey={keyOf(id)}
      home={storage}
      // Without a server there is no other place.
      place={sites?.length ? text.inThisBrowser : undefined}
    />
  ) : (
    <CannotOpen
      problem="not-found"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}

function OnServer({ site }: { site: DesktopSite }) {
  const id = projectIdSchema.safeParse(ServerRoute.useParams().id).data
  const settings = useComputerSettings()
  const menu = useDesktopMenu(settings.show)
  return (
    <>
      <ServerProjectPage
        key={`${site.id} ${id}`}
        site={site}
        menu={menu}
        id={id}
      >
        {(home) => <WithAccount site={site} id={id!} home={home} />}
      </ServerProjectPage>
      {settings.dialog()}
    </>
  )
}

function WithAccount({
  site,
  id,
  home,
}: {
  site: DesktopSite
  id: ProjectId
  home: ServerHome
}) {
  const text = useText()
  const [problem, setProblem] = useState<string | null>(null)
  const { menu, dialogs } = useAccount(site, { onProblem: setProblem })
  const closeProblem = useCallback(() => setProblem(null), [])
  return (
    <>
      <ProjectHere
        id={id}
        projectKey={keyOf(id, site.id)}
        home={home}
        accountMenu={menu}
        place={site.name}
        report={
          problem === null
            ? null
            : { title: text.somethingFailed, detail: problem }
        }
        onCloseReport={closeProblem}
      />
      {dialogs}
    </>
  )
}

interface ProjectProps extends Pick<
  Parameters<typeof OpenedProject>[0],
  "accountMenu" | "place" | "report" | "onCloseReport"
> {
  id: ProjectId
  /** Names it on this computer. */
  projectKey: ProjectKey
  home: ProjectStorage | ServerHome
}

/** First asks what applies to the project on this computer. */
function ProjectHere(props: ProjectProps) {
  const { projectKey } = props
  const [here, setHere] = useState<
    { compilers: Compilers; choices: Choices } | { error: unknown } | null
  >(null)
  useEffect(() => {
    Promise.all([
      desktop.getCompilers(),
      desktop.choices({ project: projectKey }),
    ])
      .then(([compilers, choices]) => setHere({ compilers, choices }))
      .catch((error: unknown) => setHere({ error }))
  }, [projectKey])
  if (!here) return <OpeningProject />
  // The page around this one shows it.
  if ("error" in here) throw here.error
  return <ProjectWithCompilers {...props} {...here} />
}

function ProjectWithCompilers({
  id,
  projectKey,
  home,
  compilers,
  choices,
  accountMenu,
  place,
  report,
  onCloseReport,
}: ProjectProps & {
  compilers: Compilers
  choices: Choices
}) {
  const computer = useComputer(projectKey, compilers, choices)
  const menu = useDesktopMenu(computer.showSettings)
  const refused = useRefusedLink()
  const engines = useMemo(
    () => enginesFor(projectKey, compilers),
    [projectKey, compilers]
  )
  const connectLatexServer = useCallback(
    () => connectTexlab(projectKey),
    [projectKey]
  )
  return (
    <>
      <OpenedProject
        id={id}
        home={home}
        engines={engines}
        connectLatexServer={connectLatexServer}
        menu={menu}
        accountMenu={accountMenu}
        place={place}
        report={report ?? refused.report}
        onCloseReport={report ? onCloseReport : refused.close}
        computer={computer.parts}
      />
      {computer.dialogs}
    </>
  )
}

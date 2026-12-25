import {
  Message,
  Page,
  PageLoading,
  PageMessage,
  TopBar,
  useText,
  whyRefused,
} from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import { ApiError, can, type Account, type Project } from "@unitex/server-api"
import { Button } from "@unitex/ui/components/button"
import { useProjectAccess } from "@unitex/workspace/server"
import { createLazyRoute, Navigate, useNavigate } from "@tanstack/react-router"
import { ConstructionIcon, FolderXIcon, TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useState, type ReactNode } from "react"

import { useAccount } from "./account.tsx"
import { server, useServer } from "./server.ts"
import { ServerPage } from "./server-page.tsx"

export const Route = createLazyRoute("/server/projects/$id")({
  component: ServerProjectPage,
})

/**
 * What a project on the server shows below its top bar.
 *
 * For B5: return a `ProjectWindow` here, with a storage that syncs with the
 * server. It has a top bar of its own, so this moves up to where the page has
 * its `TopBar`, and `NewProjectDialog` can ask for the language again.
 */
function openServerProject(project: Project): ReactNode {
  return <NotReady canShare={can(project.role, "manage")} />
}

function NotReady({ canShare }: { canShare: boolean }) {
  const text = useText()
  return (
    <Message
      icon={<ConstructionIcon />}
      title={text.serverProjectNotReady}
      detail={text.serverProjectNotReadyDetail(canShare)}
    />
  )
}

type Loaded = { project: Project } | { error: unknown } | null

function ServerProjectPage() {
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  const state = useServer()
  const account = state.status === "ready" ? state.account : null
  // Another account may see another project here, or none.
  return account && id ? (
    <SignedIn key={`${account.id} ${id}`} id={id} account={account} />
  ) : (
    <SignedOut id={id} />
  )
}

function SignedOut({ id }: { id?: ProjectId }) {
  const text = useText()
  return (
    <ServerPage title={text.openProject}>
      {({ account }) =>
        account ? (
          <NotFound email={account.email} />
        ) : (
          <Navigate to="/sign-in" search={{ project: id }} replace />
        )
      }
    </ServerPage>
  )
}

function SignedIn({ id, account }: { id: ProjectId; account: Account }) {
  const text = useText()
  const navigate = useNavigate()
  const [loaded, setLoaded] = useState<Loaded>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const load = useCallback(
    () =>
      server.client.getProject({ params: { project: id } }).then(
        (project) => setLoaded({ project }),
        (error: unknown) => setLoaded({ error })
      ),
    [id]
  )
  useEffect(() => void load(), [load])

  const goHome = () => void navigate({ to: "/" })
  const { menu: accountMenu, dialogs } = useAccount({ onProblem: setProblem })
  const access = useProjectAccess({
    client: server.client,
    account,
    onChange: () => void load(),
    onProblem: setProblem,
  })
  const project = loaded && "project" in loaded ? loaded.project : null

  return (
    <>
      <ServerPage
        title={project?.name ?? text.openProject}
        topBar={(menu) => (
          <TopBar
            onAllProjects={goHome}
            projectName={project?.name ?? ""}
            onShare={
              project && can(project.role, "manage")
                ? () => access.share(project)
                : undefined
            }
            menu={
              <>
                {accountMenu}
                {menu}
              </>
            }
          />
        )}
      >
        {() => {
          if (!loaded) return <PageLoading />
          if ("project" in loaded) {
            return (
              <Page>
                <div className="flex size-full flex-col">
                  {problem && (
                    <div className="p-2">
                      <Message
                        layout="bar"
                        icon={<TriangleAlertIcon className="text-warning!" />}
                        title={text.somethingFailed}
                        detail={problem}
                        onClose={() => setProblem(null)}
                      />
                    </div>
                  )}
                  {openServerProject(loaded.project)}
                </div>
              </Page>
            )
          }
          const { error } = loaded
          return error instanceof ApiError && error.code === "not-found" ? (
            <NotFound email={account.email} />
          ) : (
            <PageMessage
              icon={<TriangleAlertIcon />}
              title={text.somethingFailed}
              detail={whyRefused(error, text)}
              actions={
                <Button size="sm" onClick={() => void load()}>
                  {text.tryAgain}
                </Button>
              }
            />
          )
        }}
      </ServerPage>
      {dialogs}
      {access.dialogs}
    </>
  )
}

function NotFound({ email }: { email: string }) {
  const text = useText()
  const navigate = useNavigate()
  return (
    <PageMessage
      icon={<FolderXIcon />}
      title={text.serverProjectNotFound}
      detail={text.serverProjectNotFoundDetail(email)}
      actions={
        <Button size="sm" onClick={() => void navigate({ to: "/" })}>
          {text.allProjects}
        </Button>
      }
    />
  )
}

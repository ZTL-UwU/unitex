import {
  CannotOpen,
  MoreMenu,
  PageMessage,
  PageLoading,
  TopBar,
  useText,
} from "@unitex/app-ui"
import { Button } from "@unitex/ui/components/button"
import type { ServerState } from "@unitex/workspace/server"
import { useShellMenu } from "@unitex/workspace/shell"
import { useNavigate } from "@tanstack/react-router"
import { ServerOffIcon } from "lucide-react"
import type { ReactNode } from "react"

import { server, useDocumentTitle, useServer } from "./server.ts"

/** Signed in or not, but a server is there. */
export type ReadyServer = Extract<ServerState, { status: "ready" }>

/** What is wrong with the server, with a way out if there is one. */
export function useServerProblem() {
  const text = useText()
  const state = useServer()
  if (state.status === "unreachable") {
    return {
      title: text.serverUnreachable,
      detail: state.account
        ? text.serverUnreachableHere
        : text.serverUnreachableDetail,
      action: (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void server.refresh()}
        >
          {text.tryAgain}
        </Button>
      ),
    }
  }
  if (state.status !== "outdated") return null
  return state.part === "app"
    ? {
        title: text.appOutdated,
        detail: text.appOutdatedDetail,
        action: (
          <Button size="sm" variant="outline" onClick={() => location.reload()}>
            {text.reload}
          </Button>
        ),
      }
    : {
        title: text.serverOutdated,
        detail: text.serverOutdatedDetail,
        action: null,
      }
}

/**
 * A page that is nothing without a server. It stays empty until the server has
 * said who is signed in, so that nobody sees a page that is not for them.
 */
export function ServerPage({
  title,
  topBar,
  children,
}: {
  /** Of the browser's tab. */
  title: string
  /** `menu` goes at its end. */
  topBar?: (menu: ReactNode) => ReactNode
  children: (state: ReadyServer) => ReactNode
}) {
  const text = useText()
  const navigate = useNavigate()
  const state = useServer()
  const problem = useServerProblem()
  const { items, themeMenu, dialog } = useShellMenu(__APP_VERSION__)
  useDocumentTitle(title)
  const goHome = () => void navigate({ to: "/" })

  if (state.status === "none") {
    return <CannotOpen problem="address" onAllProjects={goHome} />
  }
  const menu = (
    <>
      {themeMenu}
      <MoreMenu label={text.more} items={items} />
    </>
  )
  return (
    <div className="flex h-full flex-col">
      {topBar?.(menu) ?? <TopBar onAllProjects={goHome} menu={menu} />}
      {state.status === "ready" ? (
        children(state)
      ) : problem ? (
        <PageMessage
          icon={<ServerOffIcon />}
          title={problem.title}
          detail={problem.detail}
          actions={
            <>
              {problem.action}
              <Button size="sm" onClick={goHome}>
                {text.allProjects}
              </Button>
            </>
          }
        />
      ) : (
        <PageLoading />
      )}
      {dialog}
    </div>
  )
}

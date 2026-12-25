import {
  CannotOpen,
  PageLoading,
  PageMessage,
  TopBar,
  useText,
  type Text,
} from "@unitex/app-ui"
import { Button } from "@unitex/ui/components/button"
import { ServerOffIcon } from "lucide-react"
import type { ReactNode } from "react"

import type { ServerState } from "../server/connection.ts"
import type { ShellMenu } from "../shell/shell-menu.tsx"
import { home, useDocumentTitle, useGo, useSite, type Site } from "./site.tsx"

/** Signed in or not, but a server is there. */
export type ReadyServer = Extract<ServerState, { status: "ready" }>

/**
 * What is wrong with a server, and what helps. In the browser, the app itself
 * comes from the server, so loading it again updates it.
 */
export function serverProblemOf(
  { unreachable }: Site,
  state: ServerState,
  text: Text
): { title: string; detail: string; help: "retry" | "reload" } | null {
  if (state.status === "unreachable") {
    const { why, account } = state
    const reason = why && unreachable?.[why]
    if (reason) return { ...reason, help: "retry" }
    return {
      title: text.serverUnreachable,
      detail: account
        ? text.serverUnreachableHere
        : text.serverUnreachableDetail,
      help: "retry",
    }
  }
  if (state.status !== "outdated") return null
  return state.part === "app"
    ? {
        title: text.appOutdated,
        detail: text.appOutdatedDetail,
        help: "reload",
      }
    : {
        title: text.serverOutdated,
        detail: text.serverOutdatedDetail,
        help: "retry",
      }
}

export function useServerProblem(site: Site) {
  const text = useText()
  const problem = serverProblemOf(site, useSite(site), text)
  if (!problem) return null
  // An installed app does not get newer by loading it again.
  const isReload = problem.help === "reload" && !site.name
  return {
    ...problem,
    action: (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          isReload ? location.reload() : void site.connection.refresh()
        }
      >
        {isReload ? text.reload : text.tryAgain}
      </Button>
    ),
  }
}

/**
 * A page that is nothing without a server. It stays empty until the server has
 * said who is signed in, so that nobody sees a page that is not for them.
 */
export function ServerPage({
  site,
  menu: { app, dialog },
  title,
  children,
}: {
  site: Site
  menu: ShellMenu
  /** Of the browser's tab. */
  title: string
  children: (state: ReadyServer) => ReactNode
}) {
  const text = useText()
  const go = useGo()
  const state = useSite(site)
  const problem = useServerProblem(site)
  useDocumentTitle(title)
  const goHome = () => void go(home)

  if (state.status === "none") {
    return <CannotOpen problem="address" onAllProjects={goHome} />
  }
  return (
    <div className="flex h-full flex-col">
      <TopBar onAllProjects={goHome} app={app} />
      {state.status === "ready" ? (
        children(state)
      ) : problem ? (
        <PageMessage
          icon={<ServerOffIcon />}
          title={problem.title}
          detail={
            site.name ? `${site.name}: ${problem.detail}` : problem.detail
          }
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

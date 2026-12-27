import {
  InvitationProblemScreen,
  InvitationScreen,
  PageMessage,
  PageLoading,
  useText,
  whyRefused,
  type InvitationProblem,
  type OpenedInvitation,
} from "@unitex/app-ui"
import { ApiError, type Project } from "@unitex/server-api"
import { Button } from "@unitex/ui/components/button"
import { TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import type { ShellMenu } from "../shell/shell-menu.tsx"
import { ServerPage, type ReadyServer } from "./server-page.tsx"
import { providersOf } from "./sign-in-page.tsx"
import { useSignOut } from "./sign-out.tsx"
import { attempt, home, useGo, type Site } from "./site.tsx"

/** Opens an invitation. Whoever shows this is the only one that has its token. */
export function InvitationPage({
  site,
  menu,
  token,
}: {
  site: Site
  menu: ShellMenu
  /** Empty if the link was not complete. */
  token: string
}) {
  const text = useText()
  return (
    <ServerPage site={site} menu={menu} title={text.invitationLink}>
      {(state) =>
        token ? (
          <Invitation key={token} site={site} token={token} state={state} />
        ) : (
          <Problem problem="missing" site={site} state={state} />
        )
      }
    </ServerPage>
  )
}

function Invitation({
  site,
  token,
  state,
}: {
  site: Site
  token: string
  state: ReadyServer
}) {
  const text = useText()
  const go = useGo()
  const { connection, pages } = site
  const { client } = connection
  const [invitation, setInvitation] = useState<OpenedInvitation | null>(null)
  const [error, setError] = useState<unknown>(null)
  /** Signing in is one step of joining, so it does not change the page. */
  const [isJoining, setJoining] = useState(false)
  const account = isJoining ? null : state.account

  const load = useCallback(
    () =>
      client.viewInvitation({ body: { token } }).then(
        ({ expiresAt, ...rest }) => {
          setInvitation({
            ...rest,
            expiresAt: expiresAt === null ? null : new Date(expiresAt),
          })
          setError(null)
        },
        (error: unknown) => setError(error)
      ),
    [client, token]
  )
  // Again for another account, which can have another role in the project.
  useEffect(() => void load(), [load, state.account?.id])

  const goTo = (project: Project | null | undefined) =>
    go(project ? pages.project(project.id) : home)

  const join = async (work: () => Promise<Project | null | undefined>) => {
    setJoining(!state.account)
    const problem = await attempt(text, async () => {
      try {
        const project = await work()
        await connection.accountChanged()
        await goTo(project)
      } catch (error) {
        if (isInvalid(error)) setError(error)
        // Signing in may have worked, and only joining not.
        await connection.accountChanged()
        throw error
      }
    })
    if (problem) setJoining(false)
    return problem
  }
  const other = useSignOut({
    onProblem: (why) => console.warn("Still signed in:", why),
  })
  const accept = () => client.acceptInvitation({ body: { token } })

  if (isInvalid(error))
    return <Problem problem="invalid" site={site} state={state} />
  if (error) {
    return (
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
  }
  if (!invitation) return <PageLoading />
  if (!invitation.project && account) {
    return <Problem problem="not-needed" site={site} state={state} />
  }
  return (
    <>
      <InvitationScreen
        server={site.name}
        invitation={invitation}
        account={account}
        providers={providersOf(
          site,
          state.options,
          text,
          { invitation: token },
          () => go(home)
        )}
        onSignUp={({ name = "", email = "", password = "" }) =>
          join(async () => {
            await client.signUp({
              body: { name, email, password, invitation: token },
            })
            // The account is new, so this is the project it was invited to.
            return (await client.listProjects())[0]
          })
        }
        onSignIn={({ email = "", password = "" }) =>
          join(async () => {
            await client.signIn({ body: { email, password } })
            return accept()
          })
        }
        onJoin={() => join(accept)}
        onOtherAccount={() => account && other.signOut(site, account)}
      />
      {other.dialog}
    </>
  )
}

const isInvalid = (error: unknown) =>
  error instanceof ApiError && error.code === "invitation-invalid"

function Problem({
  problem,
  site,
  state,
}: {
  problem: InvitationProblem
  site: Site
  state: ReadyServer
}) {
  const text = useText()
  const go = useGo()
  return (
    <InvitationProblemScreen
      problem={problem}
      actions={
        <>
          {!state.account && (
            <Button size="sm" onClick={() => void go(site.pages.signIn())}>
              {text.signIn}
            </Button>
          )}
          <Button
            size="sm"
            variant={state.account ? "default" : "outline"}
            onClick={() => void go(home)}
          >
            {text.allProjects}
          </Button>
        </>
      }
    />
  )
}

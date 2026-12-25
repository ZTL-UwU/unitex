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
import { useLocation, useNavigate } from "@tanstack/react-router"
import { TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { server } from "./server.ts"
import { ServerPage, type ReadyServer } from "./server-page.tsx"
import { attempt, providerOf } from "./sign-in-page.tsx"
import { useSignOut } from "./sign-out.tsx"

/**
 * Opens an invitation link. Its token is after the #, where no server sees it,
 * and moves from there into this component, which is the only place that has it.
 */
export function InvitationPage() {
  const text = useText()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const [token, setToken] = useState(hash)
  // Someone may open a second link in the same tab.
  if (hash && hash !== token) setToken(hash)
  useEffect(() => {
    if (hash) void navigate({ to: "/invite", replace: true })
  }, [hash, navigate])

  return (
    <ServerPage title={text.invitationLink}>
      {(state) =>
        token ? (
          <Invitation key={token} token={token} state={state} />
        ) : (
          <Problem problem="missing" state={state} />
        )
      }
    </ServerPage>
  )
}

function Invitation({ token, state }: { token: string; state: ReadyServer }) {
  const text = useText()
  const navigate = useNavigate()
  const [invitation, setInvitation] = useState<OpenedInvitation | null>(null)
  const [error, setError] = useState<unknown>(null)
  /** Signing in is one step of joining, so it does not change the page. */
  const [isJoining, setJoining] = useState(false)
  const account = isJoining ? null : state.account

  const load = useCallback(
    () =>
      server.client.viewInvitation({ body: { token } }).then(
        ({ expiresAt, ...rest }) => {
          setInvitation({ ...rest, expiresAt: new Date(expiresAt) })
          setError(null)
        },
        (error: unknown) => setError(error)
      ),
    [token]
  )
  useEffect(() => void load(), [load])

  const goTo = (project: Project | null | undefined) =>
    project
      ? navigate({ to: "/server/projects/$id", params: { id: project.id } })
      : navigate({ to: "/" })

  const join = async (work: () => Promise<Project | null | undefined>) => {
    setJoining(!state.account)
    const problem = await attempt(text, async () => {
      try {
        const project = await work()
        await server.accountChanged()
        await goTo(project)
      } catch (error) {
        if (isInvalid(error)) setError(error)
        // Signing in may have worked, and only joining not.
        await server.accountChanged()
        throw error
      }
    })
    if (problem) setJoining(false)
    return problem
  }
  const other = useSignOut({
    onProblem: (why) => console.warn("Still signed in:", why),
  })
  const accept = () => server.client.acceptInvitation({ body: { token } })

  if (isInvalid(error)) return <Problem problem="invalid" state={state} />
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
    return <Problem problem="not-needed" state={state} />
  }
  return (
    <>
      <InvitationScreen
        invitation={invitation}
        account={account}
        provider={providerOf(state.options, text, { invitation: token })}
        onSignUp={({ name = "", email = "", password = "" }) =>
          join(async () => {
            await server.client.signUp({
              body: { name, email, password, invitation: token },
            })
            // The account is new, so this is the project it was invited to.
            return (await server.client.listProjects())[0]
          })
        }
        onSignIn={({ email = "", password = "" }) =>
          join(async () => {
            await server.client.signIn({ body: { email, password } })
            return accept()
          })
        }
        onJoin={() => join(accept)}
        onOtherAccount={() => account && other.signOut(account)}
      />
      {other.dialog}
    </>
  )
}

const isInvalid = (error: unknown) =>
  error instanceof ApiError && error.code === "invitation-invalid"

function Problem({
  problem,
  state,
}: {
  problem: InvitationProblem
  state: ReadyServer
}) {
  const text = useText()
  const navigate = useNavigate()
  return (
    <InvitationProblemScreen
      problem={problem}
      actions={
        <>
          {!state.account && (
            <Button size="sm" onClick={() => void navigate({ to: "/sign-in" })}>
              {text.signIn}
            </Button>
          )}
          <Button
            size="sm"
            variant={state.account ? "default" : "outline"}
            onClick={() => void navigate({ to: "/" })}
          >
            {text.allProjects}
          </Button>
        </>
      }
    />
  )
}

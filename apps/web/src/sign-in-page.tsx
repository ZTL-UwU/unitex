import {
  SignInScreen,
  SignUpScreen,
  useText,
  whyFormRefused,
  whyProviderFailed,
  type FormProblem,
  type Provider,
  type SubmitForm,
  type Text,
} from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import type { SignInOptions } from "@unitex/workspace/server"
import { getRouteApi, Link, Navigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"

import { copies, server, signUpMode } from "./server.ts"
import { ServerPage } from "./server-page.tsx"

/** What the address of these pages can say. */
export interface SignInSearch {
  /**
   * The project to go to afterwards. It is only an ID and not an address, so
   * that a link cannot send people to another site.
   */
  project?: ProjectId
  /** Why the sign-in provider sent someone back. */
  error?: string
}

export const readSignInSearch = (
  search: Record<string, unknown>
): SignInSearch => {
  const { project, error } = search
  return {
    project: projectIdSchema.safeParse(project).data,
    error: typeof error === "string" ? error : undefined,
  }
}

/** Does what a form is for. Null if it worked, or else why not. */
export async function attempt(
  text: Text,
  work: () => Promise<unknown>
): Promise<FormProblem | null> {
  try {
    await work()
    return null
  } catch (error) {
    return whyFormRefused(error, text)
  }
}

/** Goes to the provider's site. It comes back to the sign-in page. */
export function providerOf(
  { oidc }: SignInOptions,
  text: Text,
  { project, invitation }: { project?: ProjectId; invitation?: string } = {}
): Provider | undefined {
  if (oidc === null) return undefined
  const returnTo = project ? `/sign-in?project=${project}` : "/sign-in"
  const onContinue: SubmitForm = ({ setupCode }) =>
    attempt(text, async () => {
      const { url } = await server.client.signInWithOidc({
        body: { returnTo, invitation, setupCode },
      })
      location.assign(url)
      // The form stays busy until the page is gone.
      await new Promise((resolve) => setTimeout(resolve, 10_000))
    })
  return { name: oidc, onContinue }
}

/** Where people go who are signed in. */
function Leave({ project }: SignInSearch) {
  return project ? (
    <Navigate to="/server/projects/$id" params={{ id: project }} replace />
  ) : (
    <Navigate to="/" replace />
  )
}

const signIn = getRouteApi("/sign-in")

export function SignInPage() {
  const text = useText()
  const { project, error } = signIn.useSearch()
  const [isWaiting, setWaiting] = useState(false)
  useEffect(() => void copies.isWaiting().then(setWaiting, console.warn), [])
  return (
    <ServerPage title={text.signIn}>
      {({ account, options }) => {
        if (account) return <Leave project={project} />
        const mode = signUpMode(options)
        const provider = providerOf(options, text, { project })
        const problem =
          error && whyProviderFailed(options.oidc ?? "", error, text)
        if (mode === "first") {
          return <CreateAccount isFirst options={options} problem={problem} />
        }
        return (
          <SignInScreen
            mode={mode}
            provider={provider}
            problem={problem}
            isWaiting={isWaiting}
            signUpLink={(label, className) => (
              <Link to="/sign-up" search={{ project }} className={className}>
                {label}
              </Link>
            )}
            onSignIn={({ email = "", password = "" }) =>
              attempt(text, async () => {
                await server.client.signIn({ body: { email, password } })
                await server.accountChanged()
              })
            }
          />
        )
      }}
    </ServerPage>
  )
}

const signUp = getRouteApi("/sign-up")

export function SignUpPage() {
  const text = useText()
  const { project } = signUp.useSearch()
  return (
    <ServerPage title={text.createAccount}>
      {({ account, options }) => {
        if (account) return <Leave project={project} />
        const mode = signUpMode(options)
        // The sign-in page says how to get an account.
        if (mode === "invitation" || mode === "provider") {
          return <Navigate to="/sign-in" search={{ project }} replace />
        }
        return (
          <CreateAccount
            isFirst={mode === "first"}
            options={options}
            project={project}
          />
        )
      }}
    </ServerPage>
  )
}

function CreateAccount({
  isFirst,
  options,
  problem,
  project,
}: {
  isFirst: boolean
  options: SignInOptions
  problem?: string
  project?: ProjectId
}) {
  const text = useText()
  return (
    <SignUpScreen
      isFirst={isFirst}
      provider={providerOf(options, text, { project })}
      problem={problem}
      signInLink={(label, className) => (
        <Link to="/sign-in" search={{ project }} className={className}>
          {label}
        </Link>
      )}
      onSignUp={({ name = "", email = "", password = "", setupCode }) =>
        attempt(text, async () => {
          await server.client.signUp({
            body: { name, email, password, setupCode },
          })
          await server.accountChanged()
        })
      }
    />
  )
}

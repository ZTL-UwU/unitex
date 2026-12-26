import {
  InvitationPage as SharedInvitationPage,
  SignInPage as SharedSignInPage,
  SignUpPage as SharedSignUpPage,
} from "@unitex/workspace/site"
import { useShellMenu } from "@unitex/workspace/shell"
import { getRouteApi, useLocation, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"

import { server } from "./server.ts"

const signIn = getRouteApi("/sign-in")
const signUp = getRouteApi("/sign-up")

export function SignInPage() {
  const menu = useShellMenu(__APP_VERSION__)
  const { project, error, provider } = signIn.useSearch()
  return (
    <SharedSignInPage
      provider={provider}
      site={server}
      menu={menu}
      project={project}
      error={error}
    />
  )
}

export function SignUpPage() {
  const menu = useShellMenu(__APP_VERSION__)
  const { project, error } = signUp.useSearch()
  return (
    <SharedSignUpPage
      site={server}
      menu={menu}
      project={project}
      error={error}
    />
  )
}

/**
 * The link has its token behind a `#`, which browsers do not send. The page
 * takes it out of the address at once, so that it is not in the history, and
 * nobody passes it on with a copied address.
 */
export function InvitationPage() {
  const menu = useShellMenu(__APP_VERSION__)
  const navigate = useNavigate()
  const { hash } = useLocation()
  const [token, setToken] = useState(hash)
  // Someone may open a second link in the same tab.
  if (hash && hash !== token) setToken(hash)
  useEffect(() => {
    if (hash) void navigate({ to: "/invite", replace: true })
  }, [hash, navigate])
  return <SharedInvitationPage site={server} menu={menu} token={token} />
}

import {
  SignInScreen,
  SignUpScreen,
  useText,
  whyProviderFailed,
  type Provider,
  type Text,
} from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import { useEffect, useState } from "react"

import type { SignInOptions } from "../server/connection.ts"
import type { ShellMenu } from "../shell/shell-menu.tsx"
import { ServerPage } from "./server-page.tsx"
import {
  attempt,
  GoTo,
  home,
  PageLink,
  signUpMode,
  useSite,
  type ProviderRequest,
  type Site,
} from "./site.tsx"

/** What the address of these pages can say. */
export interface SignInSearch {
  /**
   * The project to go to afterwards. It is only an ID and not an address, so
   * that a link cannot send people to another site.
   */
  project?: ProjectId
  provider?: "google"
  /** Why the sign-in provider sent someone back. */
  error?: string
}

export const readSignInSearch = (
  search: Record<string, unknown>
): SignInSearch => {
  const { project, error } = search
  return {
    project: projectIdSchema.safeParse(project).data,
    provider: search["provider"] === "google" ? "google" : undefined,
    error: typeof error === "string" ? error : undefined,
  }
}

/** The other ways to sign in, in button order. */
export function providersOf(
  site: Site,
  { google, oidc }: SignInOptions,
  text: Text,
  request: ProviderRequest = {},
  /** The browser is on another page by then, so this is for the desktop app. */
  onSignedIn?: () => Promise<void>
): Provider[] {
  const offer = (id: Provider["id"], name: string): Provider => ({
    id,
    name,
    async onContinue({ setupCode }) {
      let refused: string | undefined
      const problem = await attempt(text, async () => {
        const result = await site.signInWithProvider({
          ...request,
          provider: id,
          setupCode,
        })
        if (result === "cancelled") return
        if (result !== "done") return void (refused = result.error)
        await onSignedIn?.()
        await site.connection.accountChanged()
      })
      return refused === undefined
        ? problem
        : { message: whyProviderFailed(name, refused, text) }
    },
  })
  const providers = []
  if (google) providers.push(offer("google", "Google"))
  if (oidc) providers.push(offer("oidc", oidc))
  return providers
}

interface PageProps extends SignInSearch {
  site: Site
  menu: ShellMenu
}

/** Where people go who are signed in. */
const Leave = ({ site, project }: { site: Site; project?: ProjectId }) => (
  <GoTo address={project ? site.pages.project(project) : home} />
)

export function SignInPage({
  site,
  menu,
  project,
  provider,
  error,
}: PageProps) {
  const text = useText()
  const { connection, copies, pages } = site
  const [isWaiting, setWaiting] = useState(false)
  // Once it is known who is not signed in.
  const { status } = useSite(site)
  useEffect(
    () => void copies.isWaiting().then(setWaiting, console.warn),
    [copies, status]
  )
  return (
    <ServerPage site={site} menu={menu} title={text.signIn}>
      {({ account, options }) => {
        if (account) return <Leave site={site} project={project} />
        const mode = signUpMode(options)
        const name =
          provider === "google" && options.google ? "Google" : options.oidc
        const problem =
          error && name ? whyProviderFailed(name, error, text) : undefined
        if (mode === "first") {
          return (
            <CreateAccount
              site={site}
              isFirst
              options={options}
              problem={problem}
            />
          )
        }
        return (
          <SignInScreen
            server={site.name}
            mode={mode}
            providers={providersOf(site, options, text, { project })}
            problem={problem}
            isWaiting={isWaiting}
            signUpLink={(label, className) => (
              <PageLink
                address={pages.signUp({ project })}
                className={className}
              >
                {label}
              </PageLink>
            )}
            onSignIn={({ email = "", password = "" }) =>
              attempt(text, async () => {
                await connection.client.signIn({ body: { email, password } })
                await connection.accountChanged()
              })
            }
          />
        )
      }}
    </ServerPage>
  )
}

export function SignUpPage({ site, menu, project }: PageProps) {
  const text = useText()
  return (
    <ServerPage site={site} menu={menu} title={text.createAccount}>
      {({ account, options }) => {
        if (account) return <Leave site={site} project={project} />
        const mode = signUpMode(options)
        // The sign-in page says how to get an account.
        if (mode === "invitation" || mode === "provider") {
          return <GoTo address={site.pages.signIn({ project })} />
        }
        return (
          <CreateAccount
            site={site}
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
  site,
  isFirst,
  options,
  problem,
  project,
}: {
  site: Site
  isFirst: boolean
  options: SignInOptions
  problem?: string
  project?: ProjectId
}) {
  const text = useText()
  const { connection, pages } = site
  return (
    <SignUpScreen
      server={site.name}
      isFirst={isFirst}
      providers={providersOf(site, options, text, { project })}
      problem={problem}
      signInLink={(label, className) => (
        <PageLink address={pages.signIn({ project })} className={className}>
          {label}
        </PageLink>
      )}
      onSignUp={({ name = "", email = "", password = "", setupCode }) =>
        attempt(text, async () => {
          await connection.client.signUp({
            body: { name, email, password, setupCode },
          })
          await connection.accountChanged()
        })
      }
    />
  )
}

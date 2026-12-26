import type { FormProblem, SignUpMode, Text } from "@unitex/app-ui"
import { whyFormRefused } from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import type { Account, SignInProvider } from "@unitex/server-api"
import {
  Link,
  Navigate,
  useNavigate,
  type LinkProps,
  type NavigateOptions,
} from "@tanstack/react-router"
import { useCallback, useEffect, type ReactNode } from "react"

import type { AccountCopies } from "../server/account-copies.ts"
import type {
  ServerConnection,
  ServerState,
  SignInOptions,
  WhyUnreachable,
} from "../server/connection.ts"
import type { ServerProjectList } from "../server/project-list.ts"
import { useStore } from "../store.ts"

/** An address inside the app. */
export interface PageAddress {
  to: string
  search?: Record<string, string | undefined>
}

/** What someone can bring along to the provider. */
export interface ProviderRequest {
  /** The project to open afterwards. */
  project?: ProjectId
  invitation?: string
  setupCode?: string
}

/** One unitex server, with what an app knows of it and where its pages are. */
export interface Site {
  connection: ServerConnection
  /** What this device has of the projects there. */
  copies: AccountCopies
  projects: ServerProjectList
  /** Left out in the browser, where there is only one. */
  name?: string
  /** What to say when more is known than that it does not answer. */
  unreachable?: Record<WhyUnreachable, { title: string; detail: string }>
  pages: {
    signIn: (search?: { project?: ProjectId; error?: string }) => PageAddress
    signUp: (search?: { project?: ProjectId }) => PageAddress
    project: (id: ProjectId) => PageAddress
  }
  /**
   * Signs in with the server's provider. Rejects like the server's client.
   * `error` is the provider's code, for `whyProviderFailed`.
   */
  signInWithProvider: (
    request: ProviderRequest & { provider: SignInProvider }
  ) => Promise<"done" | "cancelled" | { error: string }>
}

export const useSite = ({ connection }: Site): ServerState =>
  useStore(connection)

/** Of a project, for `useProjectAccess`. */
export const accessIn = (
  { connection }: Site,
  account: Pick<Account, "id">
) => ({ client: connection.client, origin: connection.origin, account })

export const signUpMode = ({ signUp }: SignInOptions): SignUpMode =>
  signUp === "oidc" ? "provider" : signUp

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

// The two apps have different addresses, and the router only knows those of
// the app that it is built for.

export function useGo() {
  const navigate = useNavigate()
  return useCallback(
    (
      address: PageAddress,
      options?: { replace?: boolean; ignoreBlocker?: boolean }
    ) => navigate({ ...address, ...options } as NavigateOptions),
    [navigate]
  )
}

export const PageLink = ({
  address,
  className,
  children,
}: {
  address: PageAddress
  className?: string
  children: ReactNode
}) => (
  <Link {...(address as LinkProps)} className={className}>
    {children}
  </Link>
)

/**
 * Goes on by itself. The window of a project may just have begun to ask before
 * anyone leaves it, because its copy went with the account. It is gone now, and
 * its question with it.
 */
export const GoTo = ({ address }: { address: PageAddress }) => (
  <Navigate {...(address as NavigateOptions)} replace ignoreBlocker />
)

/** The list of projects, in both apps. */
export const home: PageAddress = { to: "/" }

/** The title of the browser's tab, while a page shows. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const before = document.title
    document.title = `${title} – unitex`
    return () => void (document.title = before)
  }, [title])
}

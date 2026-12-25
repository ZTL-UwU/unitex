import {
  accountCopies,
  connectToServer,
  type ServerState,
  type SignInOptions,
} from "@unitex/workspace/server"
import { useStore } from "@unitex/workspace"
import type { SignUpMode } from "@unitex/app-ui"
import { useEffect } from "react"

/** The unitex server that this page comes from, if one does. */
export const server = connectToServer()

/** What this device has of the projects there. */
export const copies = accountCopies(server)

export const useServer = (): ServerState => useStore(server)

export const signUpMode = ({ signUp }: SignInOptions): SignUpMode =>
  signUp === "oidc" ? "provider" : signUp

/** The title of the browser's tab, while a page shows. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const before = document.title
    document.title = `${title} – unitex`
    return () => void (document.title = before)
  }, [title])
}

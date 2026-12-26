import { API_PREFIX, type SignInProvider } from "./routes.ts"

/**
 * How the desktop app signs in with a server's provider. It opens the provider
 * in the person's own browser, which has none of the app's cookies. In front of
 * the `state` in the provider's address, the app puts the port on which it
 * listens on this computer. The provider sends the browser to the server, and
 * the server sees the port and sends it on to the app. The app then asks the
 * server at the same callback itself, with its cookies and the old `state`.
 */
export const callbackPath = (provider: SignInProvider) =>
  `${API_PREFIX}/auth/callback/${provider}`

const STATE_OF_APP = /^app\.(\d{4,5})\.([\w-]{1,200})$/

export const stateForApp = (port: number, state: string) =>
  `app.${port}.${state}`

/** Null if it is not from the app, or would lead somewhere else. */
export function readStateOfApp(
  state: string
): { port: number; state: string } | null {
  const [, digits, own] = STATE_OF_APP.exec(state) ?? []
  const port = Number(digits)
  if (!own || port < 1024 || port > 65_535) return null
  return { port, state: own }
}

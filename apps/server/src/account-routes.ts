import {
  accountSchema,
  callbackPath,
  readStateOfApp,
  type ErrorCode,
  type SignInProvider,
} from "@unitex/server-api"
import { and, eq, ne } from "drizzle-orm"

import {
  AUTH_PATH,
  ADDRESS_HEADER,
  hasAccounts,
  type Auth,
} from "./accounts.ts"
import type { Handlers } from "./api.ts"
import type { Config } from "./config.ts"
import { logError, type Database } from "./database.ts"
import { errorResponse, RequestError } from "./http.ts"
import { viewInvitation } from "./projects.ts"
import { account, session, user } from "./schema.ts"

/** Where to send a browser in which someone signs in to the desktop app. */
function addressInApp(search: URLSearchParams): string | null {
  const app = readStateOfApp(search.get("state") ?? "")
  if (!app) return null
  // Only this person's computer has it, and the code is of no use without the
  // app's cookies.
  const address = new URL(`http://127.0.0.1:${app.port}/`)
  for (const [name, value] of search) {
    address.searchParams.append(name, name === "state" ? app.state : value)
  }
  return address.href
}

/** Better Auth's codes that someone can cause without a mistake of ours. */
const codes: Record<string, [ErrorCode, string]> = {
  INVALID_EMAIL_OR_PASSWORD: ["wrong-credentials", "Wrong address or password"],
  INVALID_PASSWORD: ["wrong-credentials", "Wrong password"],
  CREDENTIAL_ACCOUNT_NOT_FOUND: [
    "wrong-credentials",
    "This account has no password",
  ],
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: [
    "email-taken",
    "There is an account with this address",
  ],
  INVALID_CALLBACK_URL: ["invalid-request", "body.returnTo: Not a safe path"],
  // Discovery failed, see `signInProviders`.
  PROVIDER_NOT_FOUND: [
    "provider-unavailable",
    "The sign-in provider cannot be reached",
  ],
  "email-taken": ["email-taken", "There is an account with this address"],
  "invitation-needed": ["invitation-needed", "Ask for an invitation"],
  "setup-code-wrong": [
    "setup-code-wrong",
    "The first account needs the setup code from the server's log",
  ],
  "invitation-invalid": [
    "invitation-invalid",
    "The invitation was used or revoked, or has expired",
  ],
}

export function createAccountRoutes(options: {
  auth: Auth
  db: Database
  config: Config
  /** Of whoever sent the request, for rate limits. */
  addressOf(request: Request): string
}) {
  const { auth, db, config, addressOf } = options

  /**
   * Passes a request on to Better Auth, through its front door: calling
   * `auth.api` would skip its rate limits and its own check of the origin.
   */
  const forward = async (
    request: Request,
    path: string,
    method: "GET" | "POST",
    body?: object
  ) => {
    const headers = new Headers(request.headers)
    headers.set(ADDRESS_HEADER, addressOf(request))
    headers.delete("content-length")
    headers.delete("transfer-encoding")
    headers.set("content-type", "application/json")
    const response = await auth.handler(
      new Request(config.origin + AUTH_PATH + path, {
        method,
        headers,
        ...(method === "POST" && { body: JSON.stringify(body ?? {}) }),
      })
    )
    if (response.status === 429) {
      const seconds = response.headers.get("x-retry-after")
      return {
        refusal: errorResponse("too-many-requests", "Try again later", seconds),
      }
    }
    if (!response.ok) {
      const { code } = (await response.json().catch(() => ({}))) as {
        code?: string
      }
      const known = codes[code ?? ""]
      if (!known) throw new Error(`Better Auth refused ${path}: ${code}`)
      return { refusal: errorResponse(...known) }
    }
    return { cookies: response.headers.getSetCookie(), response }
  }

  /** Passes on the cookies and, unlike Better Auth, never the token. */
  const reply = (cookies: string[], answer?: unknown) => {
    const response =
      answer === undefined
        ? new Response(null, { status: 204 })
        : Response.json(answer)
    for (const cookie of cookies) response.headers.append("set-cookie", cookie)
    return response
  }

  const passwordHashOf = async (email: string) => {
    const [row] = await db
      .select({ hash: account.password })
      .from(account)
      .innerJoin(user, eq(user.id, account.userId))
      .where(
        and(
          eq(user.email, email.toLowerCase()),
          eq(account.providerId, "credential")
        )
      )
    return row?.hash
  }

  const run = async (request: Request, path: string, body?: object) => {
    const { refusal, cookies } = await forward(request, path, "POST", body)
    return refusal ?? reply(cookies)
  }

  const handlers = {
    async getSignInOptions() {
      return {
        signUp: (await hasAccounts(db)) ? config.signUp : "first",
        oidc: config.oidc?.name ?? null,
        google: !!config.google,
      }
    },

    async getSession({ request }) {
      // Forwarded for its cookie: this is what keeps a session from expiring.
      const { refusal, cookies, response } = await forward(
        request,
        "/get-session",
        "GET"
      )
      if (refusal) return refusal
      const found = (await response.json()) as { user: unknown } | null
      return reply(cookies, {
        account: found && accountSchema.parse(found.user),
      })
    },

    async signUp({ request, body }) {
      const { invitation } = body
      // Better Auth first looks whether the address is taken. Only people who
      // could sign up may learn that. `accounts.ts` checks again, and for good.
      if (invitation) await viewInvitation(db, invitation)
      else if (config.signUp !== "open" && (await hasAccounts(db))) {
        throw new RequestError("invitation-needed", "Ask for an invitation")
      }
      return run(request, "/sign-up/email", body)
    },

    async signIn({ request, body }) {
      const checked = await passwordHashOf(body.email)
      const { refusal, cookies, response } = await forward(
        request,
        "/sign-in/email",
        "POST",
        body
      )
      if (refusal) return refusal
      // Checking a password takes a while. If it was changed meanwhile, the
      // sessions were ended before this one was there.
      if ((await passwordHashOf(body.email)) !== checked) {
        const { token } = (await response.json()) as { token: string }
        await db.delete(session).where(eq(session.token, token))
        return errorResponse("wrong-credentials", "The password was changed")
      }
      return reply(cookies)
    },

    async signInWithProvider({ request, params: { provider }, body }) {
      if (!config[provider]) {
        throw new RequestError("not-found", "There is no sign-in provider")
      }
      const { returnTo, invitation, setupCode } = body
      const { refusal, cookies, response } = await forward(
        request,
        "/sign-in/social",
        "POST",
        {
          provider,
          callbackURL: returnTo,
          errorCallbackURL: returnTo,
          disableRedirect: true,
          // Only the checked path selects the provider in the encrypted state.
          additionalData: { provider, invitation, setupCode },
        }
      )
      if (refusal) return refusal
      const { url } = (await response.json()) as { url: string }
      return reply(cookies, { url })
    },

    signOut: ({ request }) => run(request, "/sign-out"),

    async changePassword({ request, body, account: { id } }) {
      const { refusal, cookies, response } = await forward(
        request,
        "/change-password",
        "POST",
        {
          currentPassword: body.current,
          newPassword: body.next,
          revokeOtherSessions: true,
        }
      )
      if (refusal) return refusal
      // Better Auth ends the sessions before others can see the new password.
      // This ends those that `signIn` let in between.
      const { token } = (await response.json()) as { token: string }
      await db
        .delete(session)
        .where(and(eq(session.userId, id), ne(session.token, token)))
      return reply(cookies)
    },
  } satisfies Partial<Handlers>

  return {
    handlers,

    /** Where the provider sends the browser back to, which is a plain link. */
    async callback(request: Request, provider: SignInProvider) {
      const headers = new Headers(request.headers)
      headers.set(ADDRESS_HEADER, addressOf(request))
      const { search, searchParams } = new URL(request.url)
      const location = addressInApp(searchParams)
      if (location) {
        return new Response(null, { status: 302, headers: { location } })
      }
      // This is a person looking at a page, so take them back to ours.
      const failed = (code: string) => {
        const search = new URLSearchParams({ error: code, provider })
        const location = `${config.origin}/?${search}`
        return new Response(null, { status: 302, headers: { location } })
      }
      try {
        const response = await auth.handler(
          new Request(config.origin + callbackPath(provider) + search, {
            headers,
          })
        )
        if (response.status === 302) {
          // Without a valid state it does not know where someone came from.
          const back = new URL(
            response.headers.get("location") ?? "",
            config.origin
          )
          const code = back.pathname === "/" && back.searchParams.get("error")
          return code ? failed(code) : response
        }
        return failed(
          response.status === 429 ? "too-many-requests" : "invalid-request"
        )
      } catch (error) {
        logError("Signing in through the provider failed", error)
        return failed("internal")
      }
    },
  }
}

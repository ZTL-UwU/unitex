import { AsyncLocalStorage } from "node:async_hooks"
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto"

import {
  accountSchema,
  API_PREFIX,
  personNameSchema,
  signInProviderSchema,
  UNSAFE_IN_NAMES,
} from "@unitex/server-api"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, getOAuthState } from "better-auth/api"
import { betterAuth } from "better-auth"
import { genericOAuth, type GenericOAuthConfig } from "better-auth/plugins"
import { eq } from "drizzle-orm"

import type { Config } from "./config.ts"
import { lockForTransaction, logError, type Database } from "./database.ts"
import { RequestError } from "./http.ts"
import { acceptInvitation, holdInvitation, join } from "./projects.ts"
import * as schema from "./schema.ts"

/** Where Better Auth lives. The provider sends browsers back to a path in it. */
export const AUTH_PATH = `${API_PREFIX}/auth`
/** Set in `account-routes.ts`, never by a client. */
export const ADDRESS_HEADER = "x-unitex-client-address"

export const hasAccounts = async (db: Database) =>
  (await db.select({ id: schema.user.id }).from(schema.user).limit(1)).length >
  0

/** Turns our refusal into one that Better Auth passes on. */
const refuse = (code: string, message: string) =>
  new APIError("FORBIDDEN", { code, message })

/**
 * What the first account has to give, since anyone who can reach a new server
 * could claim it. Only in memory and in the log, so each start makes another.
 */
export const createSetupCode = () => randomBytes(15).toString("base64url")

const isSame = (a: string, b: string) => {
  const hash = (text: string) => createHash("sha256").update(text).digest()
  return timingSafeEqual(hash(a), hash(b))
}

const discoveryUrl = (issuer: string) =>
  `${issuer}/.well-known/openid-configuration`

/** Says in the log if the sign-in provider does not work. */
export async function checkProvider({ issuer }: NonNullable<Config["oidc"]>) {
  try {
    const response = await fetch(discoveryUrl(issuer), {
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`it answered ${response.status}`)
    await response.json()
  } catch (error) {
    const { message, cause } = error as Error
    console.warn(
      `Cannot use the sign-in provider ${issuer}: ${cause instanceof Error ? cause.message : message}. It is tried again whenever someone signs in with it. Passwords work.`
    )
  }
}

/**
 * The plugin asks the provider about itself when it starts, without a time
 * limit, and every request waits for that. If this failed, it asks again with
 * a limit of 10 seconds when someone signs in through the provider. So start
 * as if it had failed. Then only they depend on the provider.
 */
function signInProviders(config: Config) {
  const providers: GenericOAuthConfig[] = []
  for (const providerId of signInProviderSchema.options) {
    const settings = config[providerId]
    if (!settings) continue
    providers.push({
      providerId,
      discoveryUrl: discoveryUrl(settings.issuer),
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
      scopes: ["openid", "email", "profile"],
      requireIdTokenVerification: true,
      disableProviderLogout: true,
      // Google must supply a signed ID token. The plugin also supports
      // providers that only return an access token and a userinfo endpoint.
      ...(providerId === "google" && {
        accountSubject: ({ tokens, profile }) =>
          tokens.idToken && typeof profile.sub === "string" ? profile.sub : "",
      }),
    })
  }
  if (!providers.length) return []
  const plugin = genericOAuth({ config: providers })
  const init: typeof plugin.init = ({ socialProviders }) =>
    Promise.resolve({
      context: {
        socialProviders,
        genericOAuthPendingDiscovery: new Map(
          providers.map((p) => [p.providerId, p])
        ),
      },
    })
  return [{ ...plugin, init }]
}

/** The errors of OAuth 2.0, which say what is wrong with our settings. */
const OAUTH_ERRORS = [
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
]

/**
 * Better Auth passes on whole answers of the provider. One that repeats our
 * request has the client secret in it, so log only what is known to be safe.
 */
function logDetails(message: string, details: unknown) {
  if (details instanceof Error) return logError(message, details)
  const { status, error } = (details ?? {}) as Record<string, unknown>
  const known = [
    typeof status === "number" && status,
    OAUTH_ERRORS.includes(error as string) && error,
  ].filter(Boolean)
  console.error([message, ...known].join(" "))
}

/**
 * Better Auth for this server. Routes in `account-routes.ts` call it. No other
 * code does, and none of its own routes can be reached from outside, except
 * the one that a sign-in provider sends people back to.
 */
export function createAuth(
  db: Database,
  config: Config,
  /** Without one, nobody can create the first account. */
  setupCode?: string
) {
  // Better Auth creates an account in one transaction, and calls the hooks
  // below in between. They have to use the same one, so that an invitation is
  // used up only if there is an account afterwards.
  const creation = new AsyncLocalStorage<{
    tx: Database
    invitation?: typeof schema.invitation.$inferSelect
  }>()
  const authDatabase = Object.create(db, {
    transaction: {
      value: (work: (tx: Database) => Promise<unknown>) =>
        db.transaction((tx) => creation.run({ tx }, () => work(tx))),
    },
  }) as Database

  return betterAuth({
    appName: "unitex",
    baseURL: config.origin,
    basePath: AUTH_PATH,
    secret: config.secret,
    telemetry: { enabled: false },
    database: drizzleAdapter(authDatabase, {
      provider: "pg",
      schema,
      transaction: true,
    }),
    advanced: {
      cookiePrefix: "unitex",
      // Otherwise it is off in tests, which would then try something else.
      disableOriginCheck: false,
      database: { generateId: () => randomUUID() },
      ipAddress: { ipAddressHeaders: [ADDRESS_HEADER] },
    },
    session: { expiresIn: 30 * 24 * 60 * 60 },
    user: {
      // Applies to returning users too, before a session can be issued.
      async validateUserInfo({ source }) {
        if (source.method !== "oauth") return
        if (!source.oauth) return { error: "invalid-request" }
        const { providerId, profile } = source.oauth
        const state = await getOAuthState()
        if (state?.["provider"] !== providerId) {
          return { error: "state_mismatch" }
        }
        if (providerId === "google") {
          const verified = profile?.["email_verified"]
          if (verified !== true && verified !== "true") {
            return { error: "email-unverified" }
          }
        }
        return
      },
      additionalFields: { isAdmin: { type: "boolean", input: false } },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      revokeSessionsOnPasswordReset: true,
    },
    account: {
      // Anyone can sign up with an address that is not theirs, because no mail
      // checks it. Linking by address would let them into the account that its
      // real owner later opens through the provider.
      accountLinking: { disableImplicitLinking: true },
      updateAccountOnSignIn: false,
      // Encrypted, in the browser. The table would hold the invitation's token.
      storeStateStrategy: "cookie",
    },
    rateLimit: {
      enabled: true,
      storage: "memory",
      // By address. Checking a password is slow on purpose, so this also keeps
      // someone from occupying the server.
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 10 },
        "/change-password": { window: 60, max: 10 },
        "/sign-in/social": { window: 60, max: 20 },
        "/get-session": false,
      },
    },
    plugins: signInProviders(config),
    onAPIError: {
      errorURL: `${config.origin}/`,
      // It would print a failed query with its values. `app.ts` logs those that
      // are not answers, without them.
      throw: true,
    },
    logger: {
      level: "error",
      log: (_level, message, details) => logDetails(message, details),
    },
    databaseHooks: {
      user: {
        create: {
          async before(user, context) {
            const current = creation.getStore()
            if (!current) throw new Error("Not in a transaction")
            const { tx } = current
            // One at a time, so that only one account can be the first.
            await lockForTransaction(tx, "createUser")
            const isFirst = !(await hasAccounts(tx))
            // validateUserInfo has matched the encrypted state to the provider.
            const state =
              context?.path === "/callback/:id" ? await getOAuthState() : null
            const { invitation, setupCode: code } = (state ??
              context?.body ??
              {}) as Record<string, unknown>
            if (isFirst) {
              if (!setupCode || !isSame(String(code), setupCode)) {
                throw refuse("setup-code-wrong", "Look in the server's log")
              }
            } else if (typeof invitation === "string") {
              try {
                current.invitation = await holdInvitation(tx, invitation)
              } catch (error) {
                if (!(error instanceof RequestError)) throw error
                throw refuse(error.code, error.message)
              }
            } else if (
              config.signUp !== "open" &&
              !(state?.["provider"] === "oidc" && config.signUp === "oidc")
            ) {
              throw refuse("invitation-needed", "Ask for an invitation")
            }
            // Better Auth has looked too, but before the others were done.
            const taken = await tx.$count(
              schema.user,
              eq(schema.user.email, user.email)
            )
            if (taken) throw refuse("email-taken", "The address has an account")
            // The provider's names have not been checked yet.
            const { data: name } = personNameSchema.safeParse(
              user.name
                .replace(new RegExp(UNSAFE_IN_NAMES, "gu"), " ")
                .trim()
                .slice(0, 100)
            )
            return {
              data: {
                ...user,
                name: name ?? user.email.split("@")[0]!,
                image: null,
                isAdmin: isFirst,
              },
            }
          },
        },
      },
      session: {
        create: {
          // Someone who has an account came through the provider with an
          // invitation. For a new account, it has just been used up.
          async before({ userId }, context) {
            if (context?.path !== "/callback/:id") return
            const { invitation } = ((await getOAuthState()) ?? {}) as Record<
              string,
              unknown
            >
            if (typeof invitation !== "string") return
            await acceptInvitation(db, userId, invitation).catch(
              (error: unknown) => {
                if (!(error instanceof RequestError)) throw error
              }
            )
          },
        },
      },
      account: {
        create: {
          // Runs right after the account's user was added.
          async before(account) {
            const current = creation.getStore()
            if (current?.invitation) {
              await join(current.tx, current.invitation, account.userId)
            }
            return {
              data: {
                ...account,
                // Nothing needs the provider's tokens after signing in.
                accessToken: null,
                refreshToken: null,
                idToken: null,
              },
            }
          },
        },
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>

/** Whose session the request's cookie or token belongs to. */
export async function sessionOf(auth: Auth, headers: Headers) {
  // Only `getSession` makes a session last longer, because only it can send
  // the browser a new cookie.
  const found = await auth.api.getSession({
    headers,
    query: { disableRefresh: true },
  })
  return (
    found && { id: found.session.id, account: accountSchema.parse(found.user) }
  )
}

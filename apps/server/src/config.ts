import { resolve } from "node:path"
import { z } from "zod"

/** So the reason for a refusal, and never the value, which may be a secret. */
export class ConfigError extends Error {
  override readonly name = "ConfigError"
}

const isLocal = (url: URL) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)

/** Browsers offer hashing, and we send cookies and secrets, only on these. */
const isSecure = (url: URL) => url.protocol === "https:" || isLocal(url)

const httpUrl = z
  .url({ protocol: /^https?$/, error: "is not an http or https address" })
  .transform((value) => new URL(value))
  .refine(isSecure, "has to start with https://, except on localhost")

const number = (min: number, max: number) =>
  z.coerce
    .number({ error: "is not a number" })
    .int("is not a whole number")
    .min(min, `is below ${min}`)
    .max(max, `is above ${max}`)

/** Few different characters means a word or a pattern, not a random secret. */
const isRandom = (secret: string) =>
  secret.length >= 32 &&
  new Set(secret).size >= 10 &&
  !/change|example|secret|password/i.test(secret)

const environment = z.object({
  UNITEX_URL: httpUrl.refine(
    (url) => url.href === `${url.origin}/`,
    "has to be only the host, without a path"
  ),
  UNITEX_SECRET: z
    .string()
    .refine(
      isRandom,
      "has to be at least 32 random characters. `openssl rand -hex 32` makes some"
    ),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "has to start with postgres://"),
  UNITEX_HOST: z.string().default("127.0.0.1"),
  UNITEX_PORT: number(0, 65535).default(3000),
  UNITEX_WEB_FOLDER: z
    .string()
    .default(resolve(import.meta.dirname, "../../web/dist")),
  UNITEX_SIGN_UP: z
    .enum(["invitation", "oidc", "open"], {
      error: "has to be invitation, oidc or open",
    })
    .default("invitation"),
  UNITEX_TRUSTED_PROXIES: number(0, 10).default(0),
  UNITEX_OIDC_ISSUER: httpUrl.optional(),
  UNITEX_OIDC_CLIENT_ID: z.string().optional(),
  UNITEX_OIDC_CLIENT_SECRET: z.string().optional(),
  UNITEX_OIDC_NAME: z.string().max(50, "is too long").default("OpenID Connect"),
})

export interface Config {
  /** The address in the browser, without a slash at the end. */
  origin: string
  secret: string
  databaseUrl: string
  host: string
  port: number
  /** The build of the web app. */
  webFolder: string
  /** Who may create an account. The first account always can. */
  signUp: "invitation" | "oidc" | "open"
  /** How many reverse proxies in front add to `X-Forwarded-For`. */
  trustedProxies: number
  oidc: {
    /** What the sign-in button says. */
    name: string
    issuer: string
    clientId: string
    clientSecret: string
  } | null
}

export function readConfig(env: Record<string, string | undefined>): Config {
  // Compose files pass on variables that are not set as empty ones.
  const set = Object.fromEntries(
    Object.entries(env).filter(
      ([, value]) => value !== undefined && value !== ""
    )
  )
  const { data, error } = environment.safeParse(set)
  const problems = (error?.issues ?? []).map(({ path, message }) => {
    const name = String(path[0])
    return `${name} ${name in set ? message : "is missing"}`
  })

  const {
    UNITEX_OIDC_ISSUER: issuer,
    UNITEX_OIDC_CLIENT_ID: clientId,
    UNITEX_OIDC_CLIENT_SECRET: clientSecret,
  } = { ...set, ...data }
  if (!(issuer && clientId && clientSecret)) {
    if (issuer || clientId || clientSecret) {
      problems.push(
        "UNITEX_OIDC_ISSUER, UNITEX_OIDC_CLIENT_ID and UNITEX_OIDC_CLIENT_SECRET only work together"
      )
    } else if (data?.UNITEX_SIGN_UP === "oidc") {
      problems.push("UNITEX_SIGN_UP is oidc, but UNITEX_OIDC_ISSUER is missing")
    }
  }

  if (!data || problems.length) {
    throw new ConfigError(["Cannot start:", ...problems].join("\n  "))
  }
  return {
    origin: data.UNITEX_URL.origin,
    secret: data.UNITEX_SECRET,
    databaseUrl: data.DATABASE_URL,
    host: data.UNITEX_HOST,
    port: data.UNITEX_PORT,
    webFolder: resolve(data.UNITEX_WEB_FOLDER),
    signUp: data.UNITEX_SIGN_UP,
    trustedProxies: data.UNITEX_TRUSTED_PROXIES,
    oidc: data.UNITEX_OIDC_ISSUER
      ? {
          name: data.UNITEX_OIDC_NAME,
          issuer: data.UNITEX_OIDC_ISSUER.href.replace(/\/$/, ""),
          clientId: data.UNITEX_OIDC_CLIENT_ID!,
          clientSecret: data.UNITEX_OIDC_CLIENT_SECRET!,
        }
      : null,
  }
}

import { join, resolve } from "node:path"
import { z } from "zod"

import type { S3BlobStoreOptions } from "./blobs/index.ts"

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

/** An address that others are appended to. */
const folderUrl = httpUrl.transform((url) => url.href.replace(/\/$/, ""))

/** Often in the same private network, so it may have no HTTPS. */
const s3Endpoint = z
  .url({ protocol: /^https?$/, error: "is not an http or https address" })
  .refine((value) => {
    const { username, password, search } = new URL(value)
    return !username && !password && !search
  }, "must not contain a user name, a password or a query")

const noSpaces = z.string().regex(/^\S+$/, "contains a space")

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
  UNITEX_DATA_FOLDER: z
    .string()
    .default(resolve(import.meta.dirname, "../data")),
  UNITEX_S3_ENDPOINT: s3Endpoint.optional(),
  UNITEX_S3_BUCKET: z
    .string()
    .regex(/^[\w.-]+$/, "is not the name of a bucket")
    .optional(),
  UNITEX_S3_ACCESS_KEY_ID: noSpaces.optional(),
  UNITEX_S3_SECRET_ACCESS_KEY: noSpaces.optional(),
  UNITEX_S3_REGION: noSpaces.default("us-east-1"),
  UNITEX_S3_PREFIX: z
    .string()
    .regex(/^[\w-][\w/-]*$/, "may only contain letters, digits, _, - and /")
    .optional(),
  UNITEX_S3_ADDRESSING: z
    .enum(["path", "host"], { error: "has to be path or host" })
    .default("path"),
  UNITEX_TEXLIVE_URL: httpUrl
    .refine(
      (url) =>
        !url.username &&
        !url.password &&
        !url.href.includes("?") &&
        !url.href.includes("#"),
      "must not contain credentials, a query or a fragment"
    )
    .transform((url) => url.href.replace(/\/+$/, ""))
    .optional(),
  UNITEX_TEXLIVE_VERSION: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  UNITEX_TEXLIVE_CACHE_MB: number(32, 100000).default(2048),
  UNITEX_TEXLIVE_FOLDER: z.string().optional(),
  UNITEX_PACKAGES_FOLDER: z.string().optional(),
  UNITEX_PACKAGES_MAX_GB: number(1, 10_000).default(4),
  UNITEX_TYPST_REGISTRY: folderUrl.optional(),
  UNITEX_TEXYON_PACKAGES: folderUrl.optional(),
  UNITEX_SIGN_UP: z
    .enum(["invitation", "oidc", "open"], {
      error: "has to be invitation, oidc or open",
    })
    .default("invitation"),
  UNITEX_TRUSTED_PROXIES: number(0, 10).default(0),
  UNITEX_GOOGLE_CLIENT_ID: noSpaces.optional(),
  UNITEX_GOOGLE_CLIENT_SECRET: noSpaces.optional(),
  UNITEX_OIDC_ISSUER: httpUrl.optional(),
  UNITEX_OIDC_CLIENT_ID: z.string().optional(),
  UNITEX_OIDC_CLIENT_SECRET: z.string().optional(),
  UNITEX_OIDC_NAME: z.string().max(50, "is too long").default("OpenID Connect"),
})

const S3_SETTINGS = [
  "UNITEX_S3_ENDPOINT",
  "UNITEX_S3_BUCKET",
  "UNITEX_S3_ACCESS_KEY_ID",
  "UNITEX_S3_SECRET_ACCESS_KEY",
] as const

interface Provider {
  issuer: string
  clientId: string
  clientSecret: string
}

interface NamedProvider extends Provider {
  /** What the sign-in button says. */
  name: string
}

export interface Config {
  /** The address in the browser, without a slash at the end. */
  origin: string
  secret: string
  databaseUrl: string
  host: string
  port: number
  /** The build of the web app. */
  webFolder: string
  /** What has to survive an update, besides the database. */
  dataFolder: string
  /** Where uploaded files go, or null for the data folder. */
  s3: S3BlobStoreOptions | null
  /** Read-only objects for the LuaLaTeX engine. */
  texliveFolder?: string
  texliveSource?: {
    url: string
    version: string
    cacheFolder: string
    maxBytes: number
  }
  /** The packages that browsers need. They can be fetched again. */
  packages: {
    folder: string
    maxBytes: number
    /** Mirrors, if they don't come from the usual addresses. */
    sources: { typstPackages?: string; texlivePackages?: string }
  }
  /** Who may create an account. The first account always can. */
  signUp: "invitation" | "oidc" | "open"
  /** How many reverse proxies in front add to `X-Forwarded-For`. */
  trustedProxies: number
  google: Provider | null
  oidc: NamedProvider | null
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

  if (
    Boolean(set["UNITEX_GOOGLE_CLIENT_ID"]) !==
    Boolean(set["UNITEX_GOOGLE_CLIENT_SECRET"])
  ) {
    problems.push(
      "UNITEX_GOOGLE_CLIENT_ID and UNITEX_GOOGLE_CLIENT_SECRET only work together"
    )
  }

  if (
    Boolean(set["UNITEX_TEXLIVE_URL"]) !==
    Boolean(set["UNITEX_TEXLIVE_VERSION"])
  ) {
    problems.push(
      "UNITEX_TEXLIVE_URL and UNITEX_TEXLIVE_VERSION only work together"
    )
  }
  if (set["UNITEX_TEXLIVE_FOLDER"] && set["UNITEX_TEXLIVE_URL"]) {
    problems.push(
      "Set only one of UNITEX_TEXLIVE_FOLDER and UNITEX_TEXLIVE_URL"
    )
  }
  const s3Given = Object.keys(set).some((name) => name.startsWith("UNITEX_S3_"))
  const s3Missing = S3_SETTINGS.filter((name) => !(name in set))
  if (s3Given && s3Missing.length) {
    problems.push(
      `${S3_SETTINGS.join(", ")} only work together. Missing: ${s3Missing.join(", ")}`
    )
  }

  if (!data || problems.length) {
    throw new ConfigError(["Cannot start:", ...problems].join("\n  "))
  }
  const dataFolder = resolve(data.UNITEX_DATA_FOLDER)
  return {
    origin: data.UNITEX_URL.origin,
    secret: data.UNITEX_SECRET,
    databaseUrl: data.DATABASE_URL,
    host: data.UNITEX_HOST,
    port: data.UNITEX_PORT,
    webFolder: resolve(data.UNITEX_WEB_FOLDER),
    dataFolder,
    s3: s3Given
      ? {
          endpoint: data.UNITEX_S3_ENDPOINT!,
          bucket: data.UNITEX_S3_BUCKET!,
          accessKeyId: data.UNITEX_S3_ACCESS_KEY_ID!,
          secretAccessKey: data.UNITEX_S3_SECRET_ACCESS_KEY!,
          region: data.UNITEX_S3_REGION,
          prefix: data.UNITEX_S3_PREFIX,
          forcePathStyle: data.UNITEX_S3_ADDRESSING === "path",
        }
      : null,
    ...(data.UNITEX_TEXLIVE_URL && {
      texliveSource: {
        url: data.UNITEX_TEXLIVE_URL,
        version: data.UNITEX_TEXLIVE_VERSION!,
        cacheFolder: join(dataFolder, "texlive-cache"),
        maxBytes: data.UNITEX_TEXLIVE_CACHE_MB * 1000000,
      },
    }),
    ...(data.UNITEX_TEXLIVE_FOLDER && {
      texliveFolder: resolve(data.UNITEX_TEXLIVE_FOLDER),
    }),
    packages: {
      folder: resolve(
        data.UNITEX_PACKAGES_FOLDER ?? join(dataFolder, "packages")
      ),
      maxBytes: data.UNITEX_PACKAGES_MAX_GB * 1e9,
      sources: {
        ...(data.UNITEX_TYPST_REGISTRY && {
          typstPackages: data.UNITEX_TYPST_REGISTRY,
        }),
        ...(data.UNITEX_TEXYON_PACKAGES && {
          texlivePackages: data.UNITEX_TEXYON_PACKAGES,
        }),
      },
    },
    signUp: data.UNITEX_SIGN_UP,
    trustedProxies: data.UNITEX_TRUSTED_PROXIES,
    google: data.UNITEX_GOOGLE_CLIENT_ID
      ? {
          issuer: "https://accounts.google.com",
          clientId: data.UNITEX_GOOGLE_CLIENT_ID,
          clientSecret: data.UNITEX_GOOGLE_CLIENT_SECRET!,
        }
      : null,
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

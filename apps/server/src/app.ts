import {
  API_RANGE,
  VERSION_ROUTE,
  type ServerVersion,
} from "@unitex/project-model"
import { callbackPath, signInProviderSchema } from "@unitex/server-api"
import { getConnInfo } from "@hono/node-server/conninfo"
import { sql } from "drizzle-orm"
import { Hono } from "hono"

import packageJson from "../package.json" with { type: "json" }
import { createAccountRoutes } from "./account-routes.ts"
import { sessionOf, type Auth } from "./accounts.ts"
import { createApi, type Guard } from "./api.ts"
import type { FileStores } from "./blobs/index.ts"
import type { Config } from "./config.ts"
import { logError, type Database } from "./database.ts"
import { createFileRoutes } from "./files.ts"
import { createHistoryRoutes } from "./history-routes.ts"
import { clientAddress, errorResponse, RequestError } from "./http.ts"
import { createPackageRoutes, type Packages } from "./package-routes.ts"
import { createProjectRoutes } from "./project-routes.ts"
import { requireMembership } from "./projects.ts"
import type { Sync } from "./sync/sync.ts"
import { createTexliveRoute, texliveLinks } from "./texlive.ts"
import { createWebApp } from "./web-app.ts"

/** How long a health check waits for Postgres before answering 503. */
const HEALTH_TIMEOUT_MS = 2_000

export interface Parts {
  config: Config
  db: Database
  auth: Auth
  stores: FileStores
  sync: Sync
  packages: Packages
  healthTimeoutMs?: number
}

/**
 * Checks that Postgres answers, reusing an in-flight check so a hung query
 * cannot pile up connections when health is asked repeatedly.
 */
function createHealthCheck(db: Database, timeoutMs = HEALTH_TIMEOUT_MS) {
  let pending: Promise<boolean> | null = null
  return async (): Promise<boolean> => {
    pending ??= Promise.resolve()
      .then(() => db.execute(sql`select 1`))
      .then(
        () => {
          pending = null
          return true
        },
        () => {
          pending = null
          return false
        }
      )
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        pending,
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs)
          timer.unref()
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Who is asking, and whether they may. */
const createGuard = ({ config, db, auth }: Parts): Guard => ({
  origin: config.origin,
  accountOf: async (headers) =>
    (await sessionOf(auth, headers))?.account ?? null,
  requireAccess: (project, account, action) =>
    requireMembership(db, project, account.id, action),
})

/** Everything that answers HTTP requests. */
export function createApp(parts: Parts): Hono {
  const { config, db, auth, stores, packages, sync } = parts
  const addresses = new WeakMap<Request, string>()
  const addressOf = (request: Request) => addresses.get(request) ?? ""
  const guard = createGuard(parts)
  const accounts = createAccountRoutes({ auth, db, config, addressOf })

  const app = new Hono()

  let hasWarned = config.trustedProxies > 0
  app.use(async (context, next) => {
    const forwardedFor = context.req.header("x-forwarded-for") ?? null
    if (forwardedFor !== null && !hasWarned) {
      hasWarned = true
      console.warn(
        "A request came with X-Forwarded-For, but UNITEX_TRUSTED_PROXIES is 0. If this server is behind a proxy, set it, or all people share one rate limit."
      )
    }
    addresses.set(
      context.req.raw,
      clientAddress(
        // Tests call the app without a connection.
        (context.env as { incoming?: unknown } | undefined)?.incoming
          ? getConnInfo(context).remote.address
          : undefined,
        forwardedFor,
        config.trustedProxies
      )
    )
    await next()
    const { headers } = context.res
    headers.set("x-content-type-options", "nosniff")
    headers.set("referrer-policy", "same-origin")
    headers.set("cross-origin-resource-policy", "same-origin")
  })
  app.use("/api/*", async (context, next) => {
    await next()
    if (!["GET", "HEAD"].includes(context.req.method)) {
      parts.sync.accessMayHaveChanged()
    }
    const { headers } = context.res
    // Only TeX Live's files are for everyone.
    if (
      context.res.status >= 400 ||
      !headers.get("cache-control")?.startsWith("public")
    ) {
      headers.set("cache-control", "no-store")
    }
    // If a browser shows an answer as a page after all, it can do nothing.
    headers.set(
      "content-security-policy",
      "default-src 'none'; frame-ancestors 'none'; sandbox"
    )
  })

  const version: ServerVersion = {
    product: "unitex",
    release: packageJson.version,
    api: API_RANGE,
  }
  const checkHealth = createHealthCheck(db, parts.healthTimeoutMs)
  app.get("/api/health", async (context) => {
    const ok = await checkHealth()
    return context.json({ ok }, ok ? 200 : 503)
  })
  app.get(VERSION_ROUTE, (context) => context.json(version))
  for (const provider of signInProviderSchema.options) {
    if (config[provider]) {
      app.get(callbackPath(provider), ({ req }) =>
        accounts.callback(req.raw, provider)
      )
    }
  }
  app.route(
    "/",
    createApi(
      {
        getTexliveObject: createTexliveRoute(config, addressOf),
        ...accounts.handlers,
        ...createProjectRoutes(db, sync, guard.accountOf),
        ...createFileRoutes(db, stores, config.isDirect),
        ...createHistoryRoutes(db, sync),
      },
      guard
    )
  )
  app.all("/api/*", () => errorResponse("not-found", "There is no such route"))

  app.route("/", createPackageRoutes(packages, addressOf))
  app.route(
    "/",
    createWebApp(
      config.webFolder,
      config.origin,
      config.isDirect ? stores.linksOrigin : undefined,
      texliveLinks(config.texliveSource)?.base
    )
  )

  app.onError((error) => {
    if (error instanceof RequestError) {
      return errorResponse(error.code, error.message, error.retryAfter)
    }
    logError("A request failed", error)
    return errorResponse("internal", "Something went wrong on the server")
  })
  return app
}

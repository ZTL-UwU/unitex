import { once } from "node:events"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"

import { serve } from "@hono/node-server"

import {
  checkProvider,
  createAuth,
  createSetupCode,
  hasAccounts,
} from "./accounts.ts"
import { createApp } from "./app.ts"
import type { FileStores } from "./blobs/index.ts"
import { ConfigError, readConfig, type Config } from "./config.ts"
import { openDatabase, type Database } from "./database.ts"
import { limitLog } from "./package-routes.ts"
import { createPackageProxy } from "./packages/index.ts"
import { resetPassword } from "./reset-password.ts"
import {
  checkPackagesFolder,
  checkTexlive,
  openFileStores,
  startCleanUp,
} from "./storage.ts"
import { createSync } from "./sync/sync.ts"

/** Long enough for the largest file over a slow connection. */
const REQUEST_MS = 30 * 60_000
/** Nobody needs long for the headers. */
const HEADERS_MS = 30_000

/** How long requests may take to finish after a stop signal. */
const SHUTDOWN_MS = 10_000

async function start() {
  const config = readConfig(process.env)
  const stores = await openFileStores(config)
  await checkPackagesFolder(config.packages.folder)
  await checkTexlive(config)
  const { db, close } = await openDatabase(config.databaseUrl)
  try {
    await startServer(config, stores, db, close)
  } catch (error) {
    // Its connections would keep the process running.
    await close()
    throw error
  }
}

async function startServer(
  config: Config,
  stores: FileStores,
  db: Database,
  close: () => Promise<void>
) {
  const setupCode = createSetupCode()
  const auth = createAuth(db, config, setupCode)
  const sync = createSync({ config, db, auth, stores })
  const packages = createPackageProxy({
    cacheFolder: config.packages.folder,
    maxCacheBytes: config.packages.maxBytes,
    sources: config.packages.sources,
    log: limitLog(console.warn),
  })
  const app = createApp({ config, db, auth, stores, packages, sync })
  const isNew = !(await hasAccounts(db))
  // Only probe the configured issuer. Contact Google when someone chooses it.
  if (config.oidc) void checkProvider(config.oidc)

  const server = serve({
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
    serverOptions: { requestTimeout: REQUEST_MS, headersTimeout: HEADERS_MS },
  })
  // Rejects if the port is in use, for example.
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  console.log(`Serving ${config.origin} on port ${port}`)
  if (isNew) {
    console.log(
      `There is no account yet. The first one becomes the administrator and needs this setup code: ${setupCode}`
    )
  }
  const stopCleanUp = startCleanUp(db, stores)

  sync.attach(server as Server)

  const stop = () => {
    // A second signal ends the process at once.
    process.off("SIGTERM", stop).off("SIGINT", stop)
    stopCleanUp()
    // Also closes connections that have no request.
    const closed = new Promise((resolve) => server.close(resolve))
    void Promise.all([closed, sync.close()]).then(close)
    setTimeout(() => {
      if ("closeAllConnections" in server) server.closeAllConnections()
    }, SHUTDOWN_MS).unref()
  }
  process.on("SIGTERM", stop).on("SIGINT", stop)
}

async function runResetPassword(email: string) {
  const config = readConfig(process.env)
  const { db, close } = await openDatabase(config.databaseUrl)
  try {
    const password = await resetPassword(createAuth(db, config), email)
    if (!password) {
      throw new ConfigError(
        `No account with a password has the address ${email}`
      )
    }
    console.log(`The new password of ${email} is ${password}`)
  } finally {
    await close()
  }
}

const [command, argument] = process.argv.slice(2)
try {
  if (!command) await start()
  else if (command === "reset-password" && argument) {
    await runResetPassword(argument)
  } else {
    throw new ConfigError(
      "Without arguments this starts the server. `reset-password <email>` gives an account a new password."
    )
  }
} catch (error) {
  // Mistakes of whoever runs this need no stack trace.
  console.error(error instanceof ConfigError ? error.message : error)
  process.exitCode = 1
}

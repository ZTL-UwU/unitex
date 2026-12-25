import { serve } from "@hono/node-server"
import type { BlobStore } from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"

import {
  checkProvider,
  createAuth,
  createSetupCode,
  hasAccounts,
} from "./accounts.ts"
import { createApp } from "./app.ts"
import { ConfigError, readConfig } from "./config.ts"
import { openDatabase } from "./database.ts"
import { resetPassword } from "./reset-password.ts"

/** Where task B3 chooses between a disk and S3. */
function openBlobStore(): BlobStore {
  console.warn("Uploaded files are only in memory, and lost when this stops.")
  return new MemoryBlobStore()
}

/** Long enough for the largest file over a slow connection. */
const REQUEST_MS = 30 * 60_000
/** Nobody needs long for the headers. */
const HEADERS_MS = 30_000

/** How long requests may take to finish after a stop signal. */
const SHUTDOWN_MS = 10_000

async function start() {
  const config = readConfig(process.env)
  const { db, close } = await openDatabase(config.databaseUrl)
  const setupCode = createSetupCode()
  const auth = createAuth(db, config, setupCode)
  const app = createApp({ config, db, auth, blobs: openBlobStore() })
  const isNew = !(await hasAccounts(db))
  if (config.oidc) void checkProvider(config.oidc)

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
      serverOptions: { requestTimeout: REQUEST_MS, headersTimeout: HEADERS_MS },
    },
    ({ port }) => {
      console.log(`Serving ${config.origin} on port ${port}`)
      if (isNew) {
        console.log(
          `There is no account yet. The first one becomes the administrator and needs this setup code: ${setupCode}`
        )
      }
    }
  )

  const stop = () => {
    // A second signal ends the process at once.
    process.off("SIGTERM", stop).off("SIGINT", stop)
    // Also closes connections that have no request.
    server.close(() => void close())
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

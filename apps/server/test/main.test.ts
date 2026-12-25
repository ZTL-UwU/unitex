import { spawn } from "node:child_process"
import { once } from "node:events"
import { join } from "node:path"

import { checkServer } from "@unitex/server-api"
import { expect, test } from "vitest"

import { createPostgresDatabase, testConfig } from "./server.ts"

const postgresUrl = process.env["UNITEX_TEST_DATABASE_URL"]

// PGlite lives in one process, so this needs a real server.
test.runIf(postgresUrl)(
  "two servers start at once on an empty database, and stop when told to",
  async () => {
    const { url, drop } = await createPostgresDatabase(postgresUrl!)
    const start = () =>
      spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
        env: {
          UNITEX_URL: testConfig.origin,
          UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
          UNITEX_PORT: "0",
          DATABASE_URL: url,
        },
        stdio: ["ignore", "pipe", "inherit"],
      })
    const servers = [start(), start()]
    try {
      for (const server of servers) {
        const [line] = (await once(server.stdout, "data")) as [Buffer]
        const port = /on port (\d+)/.exec(String(line))![1]
        // Leaves a connection open, which must not keep the server running.
        const origin = `http://127.0.0.1:${port}`
        expect(await checkServer({ origin })).toMatchObject({ ok: true })
      }
      for (const server of servers) {
        const exit = once(server, "exit")
        server.kill("SIGTERM")
        expect(await exit).toEqual([0, null])
      }
    } finally {
      for (const server of servers) server.kill("SIGKILL")
      await drop()
    }
  }
)

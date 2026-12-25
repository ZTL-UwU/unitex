import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkServer } from "@unitex/server-api"
import { expect, test } from "vitest"

import { createPostgresDatabase, testConfig } from "./server.ts"

const postgresUrl = process.env["UNITEX_TEST_DATABASE_URL"]

const start = (settings: Record<string, string>) =>
  spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    env: {
      UNITEX_URL: testConfig.origin,
      UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
      UNITEX_PORT: "0",
      ...settings,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })

/** Resolves when the process has ended by itself. */
async function failToStart(settings: Record<string, string>) {
  const server = start(settings)
  let output = ""
  server.stderr.on("data", (text) => (output += text))
  const giveUp = setTimeout(() => server.kill("SIGKILL"), 8000)
  const [code] = await once(server, "close")
  clearTimeout(giveUp)
  return { code, output }
}

test("a folder for packages that can't be written stops the start", async () => {
  const folder = await mkdtemp(join(tmpdir(), "unitex-data-"))
  await writeFile(join(folder, "file"), "")
  const { code, output } = await failToStart({
    DATABASE_URL: "postgres://127.0.0.1:1/none",
    UNITEX_DATA_FOLDER: folder,
    UNITEX_PACKAGES_FOLDER: join(folder, "file"),
  })
  expect(output).toMatch(/UNITEX_PACKAGES_FOLDER/)
  expect(code).toBe(1)
  await rm(folder, { recursive: true })
})

test.runIf(postgresUrl)(
  "a port in use ends the process",
  async () => {
    const { url, drop } = await createPostgresDatabase(postgresUrl!)
    const folder = await mkdtemp(join(tmpdir(), "unitex-data-"))
    const other = createServer().listen(0, "127.0.0.1")
    await once(other, "listening")
    const { code, output } = await failToStart({
      DATABASE_URL: url,
      UNITEX_DATA_FOLDER: folder,
      UNITEX_PORT: String((other.address() as AddressInfo).port),
    })
    expect(output).toMatch(/EADDRINUSE/)
    expect(code).toBe(1)
    other.close()
    await drop()
    await rm(folder, { recursive: true })
  },
  15_000
)

// PGlite lives in one process, so this needs a real server.
test.runIf(postgresUrl)(
  "two servers start at once on an empty database, and stop when told to",
  async () => {
    const { url, drop } = await createPostgresDatabase(postgresUrl!)
    const folder = await mkdtemp(join(tmpdir(), "unitex-data-"))
    const settings = { DATABASE_URL: url, UNITEX_DATA_FOLDER: folder }
    const servers = [start(settings), start(settings)]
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
      await rm(folder, { recursive: true })
    }
  }
)

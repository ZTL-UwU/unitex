import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { access, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { Page } from "@playwright/test"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"

import { expect, test as base } from "../fixtures.ts"
import { playPackageSites } from "../package-sites.ts"
import { keepQueriesWhole } from "./whole-queries.ts"

const main = resolve(import.meta.dirname, "../../apps/server/dist/main.js")

export interface UnitexServer {
  url: string
  /** What the first account needs. */
  setupCode: string
  /** For what only someone at the server's own database could do. */
  sql(command: string): Promise<unknown>
  stop(): Promise<void>
}

/**
 * The server as it is installed, from the last `bun run build`, with an empty
 * database and data folder that are gone afterwards. PGlite is Postgres in this process.
 */
export async function startUnitexServer(
  port: number,
  settings: Record<string, string> = {}
): Promise<UnitexServer> {
  await access(main).catch(() => {
    throw new Error("Run `bun run build` first")
  })
  const db = keepQueriesWhole(await PGlite.create())
  const database = new PGLiteSocketServer({
    db,
    host: "127.0.0.1",
    port: 0,
    // As many as the server's pool opens.
    maxConnections: 10,
  })
  await database.start()
  const dataFolder = await mkdtemp(join(tmpdir(), "unitex-data-"))
  const url = `http://127.0.0.1:${port}`
  // As the container starts it.
  const server = spawn("bun", ["--no-env-file", "--no-install", main], {
    env: {
      PATH: process.env.PATH,
      UNITEX_URL: url,
      UNITEX_PORT: String(port),
      UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
      DATABASE_URL: `postgres://postgres:postgres@${database.getServerConn()}/postgres`,
      UNITEX_DATA_FOLDER: dataFolder,
      ...settings,
    },
    stdio: ["ignore", "pipe", "inherit"],
  })
  const setupCode = await readSetupCode(server)
  return {
    url,
    setupCode,
    sql: (command) => db.exec(command),
    async stop() {
      if (server.exitCode === null) {
        server.kill("SIGKILL")
        await once(server, "exit")
      }
      await database.stop()
      await db.close()
      await rm(dataFolder, { recursive: true })
    },
  }
}

async function readSetupCode(server: ChildProcess): Promise<string> {
  let log = ""
  for await (const chunk of server.stdout!) {
    log += String(chunk)
    const found = /setup code: (\S+)/.exec(log)
    if (found) {
      // Otherwise the server would stop when nobody reads on.
      server.stdout!.resume()
      return found[1]!
    }
  }
  throw new Error(`The server did not start: ${log}`)
}

/** Invented people. The first account is Ann's, who runs the server. */
export const people = {
  ann: { name: "Ann Example", email: "ann@example.com" },
  ben: { name: "Ben Example", email: "ben@example.com" },
}
export const password = "correct horse"

export const test = base.extend<
  {
    signIn: (page: Page, who: keyof typeof people) => Promise<void>
    packageRequests: string[]
  },
  { server: UnitexServer }
>({
  server: [
    // Playwright reads the fixtures a function needs from its first parameter.
    async ({}, use, { parallelIndex }) => {
      const server = await startUnitexServer(4210 + parallelIndex)
      await use(server)
      await server.stop()
    },
    { scope: "worker" },
  ],
  baseURL: ({ server }, use) => use(server.url),
  /** What the engines asked other sites for. */
  packageRequests: [
    async ({ context, sameOriginOnly: _ }, use) =>
      use(await playPackageSites(context)),
    { auto: true },
  ],
  /** Without the form. Makes the first account if there is none. */
  signIn: ({ server }, use) =>
    use(async (page, who) => {
      const send = (path: string, data: object) =>
        page.request.post(`${server.url}/api/v1${path}`, {
          data,
          headers: { origin: server.url },
        })
      const person = { ...people[who], password }
      if ((await send("/sign-in", person)).ok()) return
      const made = await send("/sign-up", {
        ...person,
        setupCode: server.setupCode,
      })
      expect(made.ok(), `the account of ${who}`).toBe(true)
    }),
})

export { expect }

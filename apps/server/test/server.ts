import { randomUUID } from "node:crypto"

import { PGlite } from "@electric-sql/pglite"
import type { BlobStore, ProjectId } from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import { createClient, type Client, type Role } from "@unitex/server-api"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { Client as PgClient } from "pg"

import { createAuth } from "../src/accounts.ts"
import { createApp } from "../src/app.ts"
import type { Config } from "../src/config.ts"
import {
  migrationsFolder,
  openDatabase,
  type Database,
} from "../src/database.ts"
import { projectMember } from "../src/schema.ts"

/** Set this to run the same tests in databases of their own on a real server. */
const postgresUrl = process.env["UNITEX_TEST_DATABASE_URL"]

/**
 * An empty database, with the tables. PGlite is Postgres in this process. It
 * runs one transaction at a time, so only a real server shows some races.
 */
export async function openTestDatabase(): Promise<{
  db: Database
  close(): Promise<void>
}> {
  if (!postgresUrl) {
    const lite = new PGlite()
    const schema = await import("../src/schema.ts")
    const db = drizzle(lite, { schema })
    await migrate(db, { migrationsFolder })
    return { db, close: () => lite.close() }
  }
  const { url, drop } = await createPostgresDatabase(postgresUrl)
  const { db, close } = await openDatabase(url)
  return {
    db,
    async close() {
      await close()
      await drop()
    },
  }
}

export async function createPostgresDatabase(server: string) {
  const name = `unitex_test_${randomUUID().replaceAll("-", "")}`
  const run = async (query: string) => {
    const client = new PgClient({ connectionString: server })
    await client.connect()
    await client.query(query).finally(() => client.end())
  }
  await run(`create database ${name}`)
  const url = new URL(server)
  url.pathname = name
  return { url: url.href, drop: () => run(`drop database ${name}`) }
}

export const testConfig: Config = {
  origin: "https://unitex.test",
  secret: "a test does not need a random value here",
  databaseUrl: "",
  host: "127.0.0.1",
  port: 0,
  webFolder: import.meta.dirname,
  signUp: "invitation",
  // So that each person can have an address, and with it rate limits.
  trustedProxies: 1,
  oidc: null,
}

export const PASSWORD = "correct horse battery"
export const SETUP_CODE = "the code from the log"

/** A browser: it keeps cookies and says which page a request comes from. */
export class Browser {
  readonly cookies = new Map<string, string>()
  readonly address = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join(".")}`
  readonly client: Client
  private readonly app: { request: ReturnType<typeof createApp>["request"] }
  private readonly origin: string

  constructor(app: Browser["app"], origin = testConfig.origin) {
    this.app = app
    this.origin = origin
    this.client = createClient({
      origin,
      fetch: (url, init) => this.fetch(url, init),
    })
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (!headers.has("origin")) headers.set("origin", this.origin)
    headers.set("x-forwarded-for", this.address)
    if (this.cookies.size) {
      const all = [...this.cookies].map(([name, value]) => `${name}=${value}`)
      headers.set("cookie", all.join("; "))
    }
    const response = await this.app.request(new URL(url, this.origin).href, {
      ...init,
      headers,
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
      if (value) this.cookies.set(name!, value)
      else this.cookies.delete(name!)
    }
    return response
  }
}

export interface Person extends Browser {
  id: string
  email: string
}

export async function startServer(options: Partial<Config> = {}) {
  const { db, close } = await openTestDatabase()
  const config = { ...testConfig, ...options }
  const auth = createAuth(db, config, SETUP_CODE)
  const blobs: BlobStore = new MemoryBlobStore()
  const app = createApp({ config, db, auth, blobs })
  // The first account, so that everyone later is an ordinary one.
  let admin: Person | undefined

  const signUp = async (
    name: string,
    invitation?: string,
    browser = new Browser(app, config.origin)
  ): Promise<Person> => {
    const email = `${name}-${randomUUID().slice(0, 8)}@example.org`
    await browser.client.signUp({
      body: {
        name,
        email,
        password: PASSWORD,
        invitation,
        setupCode: SETUP_CODE,
      },
    })
    const { account } = await browser.client.getSession()
    return Object.assign(browser, { id: account!.id, email })
  }

  return {
    app,
    auth,
    blobs,
    close,
    config,
    db,
    signUp,
    browser: () => new Browser(app, config.origin),

    /** Someone with an account and no projects. */
    async person(name: string): Promise<Person> {
      admin ??= await signUp("admin")
      const { id } = await admin.client.createProject({ body: { name: "x" } })
      const { token } = await admin.client.createInvitation({
        params: { project: id },
        body: { role: "viewer" },
      })
      const person = await signUp(name, token)
      await admin.client.deleteProject({ params: { project: id } })
      return person
    },

    async addMember(project: ProjectId, { id }: Person, role: Role) {
      await db
        .insert(projectMember)
        .values({ projectId: project, userId: id, role })
    },
  }
}

export type TestServer = Awaited<ReturnType<typeof startServer>>

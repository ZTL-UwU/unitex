import { resolve } from "node:path"

import { DrizzleQueryError, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import type {
  PgDatabase,
  PgQueryResultHKT,
  PgTransactionConfig,
} from "drizzle-orm/pg-core"
import { Pool, type PoolClient } from "pg"

import * as schema from "./schema.ts"

/** Postgres, or PGlite in tests. A transaction is one too. */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>

/** Beside `src/` and beside `dist/`. */
export const migrationsFolder = resolve(import.meta.dirname, "../drizzle")

/** So that numbers for `pg_advisory_lock` are not used for two things. */
const LOCKS = { migrate: 1_853_190_001, createUser: 1_853_190_002 }

/** Until the transaction ends, others that ask for the same lock wait. */
export const lockForTransaction = (tx: Database, lock: keyof typeof LOCKS) =>
  tx.execute(sql`select pg_advisory_xact_lock(${LOCKS[lock]})`)

/**
 * Up to 8 uploads and the clean-up hold a connection while they wait for the
 * storage of files, which can be slow. The others are for everyone else.
 */
const MAX_CONNECTIONS = 20

/** How long to wait for a connection, a new one or one that others use. */
const CONNECT_MS = 5000
/** How long a query, or a whole transaction, may take. None of ours does. */
const MAX_MS = 10_000

/**
 * For `db.transaction`, if it also waits for the storage of files, or for up to
 * a minute for others who do.
 */
export const patiently: PgTransactionConfig & { maxMs: number } = {
  maxMs: 3 * 60_000,
  // The default. With PGlite, Drizzle needs a setting that it knows.
  isolationLevel: "read committed",
}

/**
 * Connects and brings the tables up to date.
 *
 * A connection can break without a word, as when a firewall forgets it. The
 * system notices only after a quarter of an hour that nobody answers, so each
 * use of a connection has a time limit. After that it leaves the pool. Postgres
 * has the same limit, or a transaction that broke off would keep its locks.
 */
export async function openDatabase(url: string, maxMs = MAX_MS) {
  const pool = new Pool({
    connectionString: url,
    max: MAX_CONNECTIONS,
    connectionTimeoutMillis: CONNECT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    idle_in_transaction_session_timeout: maxMs,
  })
  // Losing a connection must not end the process, also not during a
  // transaction, when the pool doesn't listen.
  pool.on("connect", (client) =>
    client.on("error", (error: Error & { code?: string }) =>
      // Not the whole error, which contains the connection with its secrets.
      console.error(
        `Lost a database connection: ${error.message} (${error.code})`
      )
    )
  )
  // The same errors again, of connections that nobody uses.
  pool.on("error", () => {})
  try {
    // One connection does both, because the lock belongs to it.
    const client = await pool.connect()
    try {
      // Two servers may start at once, as when one replaces the other.
      await client.query("select pg_advisory_lock($1)", [LOCKS.migrate])
      await migrate(drizzle(client), { migrationsFolder })
      await client.query("select pg_advisory_unlock($1)", [LOCKS.migrate])
    } finally {
      client.release()
    }
  } catch (error) {
    await pool.end()
    throw error
  }

  async function withClient<T>(
    maxMs: number,
    work: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    const client = await pool.connect()
    // Ends the query that waits for an answer too.
    const timer = setTimeout(() => void client.end(), maxMs)
    try {
      return await work(client)
    } finally {
      clearTimeout(timer)
      client.release()
    }
  }
  // As Drizzle calls it for everything that is not in a transaction.
  const query = (text: string, values: unknown[]) =>
    withClient(maxMs, (client) => client.query(text, values))
  Object.assign(pool, { query })
  const db: Database = drizzle(pool, { schema })
  // Drizzle keeps the connection for ever if it is lost before `begin`. After
  // MAX_CONNECTIONS of these, nothing would work any more.
  db.transaction = (work, config?: Partial<typeof patiently>) =>
    withClient(config?.maxMs ?? maxMs, (client) =>
      drizzle(client, { schema }).transaction(async (tx) => {
        if (config?.maxMs) {
          const limit = sql.raw(String(config.maxMs))
          await tx.execute(
            sql`set local idle_in_transaction_session_timeout = ${limit}`
          )
        }
        return work(tx)
      }, config)
    )
  return { db, close: () => pool.end() }
}

/**
 * Logs an error without the values of a failed query, which can be addresses
 * of people or tokens of sessions.
 */
export function logError(what: string, error: unknown) {
  let query = error
  while (query instanceof Error && !(query instanceof DrizzleQueryError)) {
    query = query.cause
  }
  if (query instanceof DrizzleQueryError) {
    const { message, code } = query.cause as Error & { code?: string }
    console.error(`${what}: ${message} (${code})\n${query.query}`)
  } else {
    console.error(`${what}:`, error)
  }
}

/** Whether Postgres refused because a row that is referred to is gone. */
export const isMissingReference = (error: unknown) =>
  error instanceof DrizzleQueryError &&
  (error.cause as { code?: string }).code === "23503"

import { resolve } from "node:path"

import { DrizzleQueryError, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import { Pool } from "pg"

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

/** Connects and brings the tables up to date. */
export async function openDatabase(url: string) {
  const pool = new Pool({ connectionString: url, max: MAX_CONNECTIONS })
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
  const db: Database = drizzle(pool, { schema })
  // Drizzle keeps the connection for ever if it is lost before `begin`. After
  // MAX_CONNECTIONS of these, nothing would work any more.
  db.transaction = async (work, config) => {
    const client = await pool.connect()
    try {
      return await drizzle(client, { schema }).transaction(work, config)
    } finally {
      client.release()
    }
  }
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
